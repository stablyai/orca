import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_COMMIT_PATTERN } from '#shared/plugins/installation/plugin-install-lockfile'
import {
  parsePluginGitUrl,
  type PluginGitRemoteUrl
} from '#shared/plugins/installation/plugin-git-url'
import {
  pluginGitCloneArgs,
  pluginGitConfigArgs,
  pluginGitFetchBlobsUpToArgs,
  pluginGitFetchRevisionArgs,
  PLUGIN_GIT_FETCH_OBJECTS_ARGS,
  pluginGitResolveUrlArgs,
  pluginGitSupportsBlobFetch
} from '#shared/plugins/installation/plugin-git-arguments'
import { isSafePluginGitRef } from '#shared/plugins/installation/plugin-git-install-input'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import { errorMessage } from '#shared/errors/error-message'
import {
  readGitCommandFailureStderr,
  readGitCommandFailureText
} from '#shared/git/commands/git-command-failure-text'
import { MAX_PLUGIN_TOTAL_BYTES } from '../artifacts/plugin-content-hash'
import {
  materializePluginGitTree,
  type PluginGitBytesRunner,
  type PluginGitObjectFetcher
} from './plugin-git-tree'
import { directoryBytes } from './plugin-git-directory-bytes'
import { PLUGIN_GIT_CLONE_TEMP_PREFIX } from './plugin-git-temp-sweep'

const PLUGIN_GIT_TIMEOUT_MS = 120_000
// Why headroom over the tree cap: a depth-1 pack of incompressible files carries per-object overhead.
export const PLUGIN_GIT_DOWNLOAD_MAX_BYTES = MAX_PLUGIN_TOTAL_BYTES + 16 * 1024 * 1024
const DOWNLOAD_POLL_MS = 200
const SHA1_COMMIT_PATTERN = /^[0-9a-f]{40}$/

const mainProcessGitBytes: PluginGitBytesRunner = async (args, options) =>
  (
    await gitExecFileAsyncBuffer(args, {
      cwd: options.cwd,
      // Why offline: a blob a blobless repository lacks must fail, not lazily fetch past the download cap.
      env: offlineGitEnv(),
      timeout: options.timeoutMs,
      maxBuffer: options.maxBytes,
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {})
    })
  ).stdout

/** Overrides any user `protocol.<helper>.allow`, so an insteadOf rewrite cannot reach a custom
 *  git-remote-* helper; a stricter inherited allowlist still narrows it. */
export function pluginGitAllowedProtocols(inherited = process.env.GIT_ALLOW_PROTOCOL): string {
  const allowed = ['https', 'ssh']
  if (inherited === undefined) {
    return allowed.join(':')
  }
  const narrowed = new Set(inherited.split(':'))
  // An empty list allows no transport, matching Git's reading of an empty variable.
  return allowed.filter((name) => narrowed.has(name)).join(':')
}

const pluginGitShutdown = new AbortController()

/** Stops every running and later plugin Git call so no clone outlives the app. */
export function abortPluginGitForShutdown(): void {
  pluginGitShutdown.abort()
}

/** Runs system Git with argv-only invocation so credential helpers and SSH
 * remotes work without exposing an executable remote-helper surface. */
export async function runPluginGit(
  args: string[],
  cwd: string,
  signal?: AbortSignal,
  stdin?: string
): Promise<string> {
  const { stdout } = await gitExecFileAsync(args, {
    cwd,
    ...(stdin !== undefined ? { stdin } : {}),
    env: { ...process.env, GIT_ALLOW_PROTOCOL: pluginGitAllowedProtocols() },
    timeout: PLUGIN_GIT_TIMEOUT_MS,
    signal: signal ? AbortSignal.any([signal, pluginGitShutdown.signal]) : pluginGitShutdown.signal,
    // Why: abort must stop remote-https and index-pack too, and settle only once they exit.
    terminationBarrier: true
  })
  return stdout.trim()
}

export const PLUGIN_GIT_DOWNLOAD_TOO_LARGE = 'plugin repository exceeds the download size limit'

/** Git has no client-side fetch size limit, so poll the pack landing on disk and stop it.
 *  The cap is approximate: a fast link can overshoot by one poll interval of transfer. */
async function runBoundedDownload(
  args: string[],
  cwd: string,
  repository: string,
  maxBytes: number,
  stdin?: string
): Promise<void> {
  const controller = new AbortController()
  let exceeded = false
  let measuring = false
  const timer = setInterval(() => {
    if (measuring) {
      return
    }
    measuring = true
    void directoryBytes(repository)
      .then((bytes) => {
        if (bytes > maxBytes && !controller.signal.aborted) {
          exceeded = true
          controller.abort()
        }
      })
      .finally(() => {
        measuring = false
      })
  }, DOWNLOAD_POLL_MS)
  try {
    await runPluginGit(args, cwd, controller.signal, stdin)
  } catch (error) {
    if (exceeded) {
      throw new Error(PLUGIN_GIT_DOWNLOAD_TOO_LARGE)
    }
    throw error
  } finally {
    clearInterval(timer)
  }
  if ((await directoryBytes(repository)) > maxBytes) {
    throw new Error(PLUGIN_GIT_DOWNLOAD_TOO_LARGE)
  }
}

export const gitSupportsBlobFetch = memoizeSuccessfulLoad(() =>
  runPluginGit(['version'], tmpdir()).then(pluginGitSupportsBlobFetch)
)

export type PluginGitBloblessDecision =
  | { allowed: true; protocol: 'https' | 'ssh' }
  | { allowed: false; reason: string }

function describeRejectedResolvedUrl(resolved: string): string {
  const helper = /^([a-z][a-z0-9+.-]*)::/i.exec(resolved)
  if (helper) {
    return `resolved URL uses unsupported remote helper "${helper[1]!.toLowerCase()}::"`
  }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(resolved)
  if (scheme) {
    const protocol = scheme[1]!.toLowerCase()
    return protocol !== 'https' && protocol !== 'ssh'
      ? `resolved URL uses unsupported transport "${protocol}://"`
      : 'resolved URL failed plugin Git URL validation'
  }
  if (/^(?:\/|[a-zA-Z]:[\\/]|\\\\|\.\.?[\\/])/.test(resolved)) {
    return 'resolved URL points to a local path'
  }
  return 'resolved URL failed plugin Git URL validation'
}

/** Whether Git downloads `url` over an allowed HTTPS or SSH transport once insteadOf rewrites apply. */
export async function resolvePluginGitBloblessTransport(
  url: string
): Promise<PluginGitBloblessDecision> {
  const parsed = parsePluginGitUrl(url)
  if (!parsed) {
    return { allowed: false, reason: 'invalid plugin Git URL' }
  }
  const resolved = await runPluginGit(pluginGitResolveUrlArgs(parsed.gitUrl), tmpdir())
  const resolvedParsed = parsePluginGitUrl(resolved)
  if (!resolvedParsed) {
    return { allowed: false, reason: describeRejectedResolvedUrl(resolved) }
  }
  const allowedProtocols = new Set(pluginGitAllowedProtocols().split(':').filter(Boolean))
  if (!allowedProtocols.has(resolvedParsed.protocol)) {
    return {
      allowed: false,
      reason: `resolved protocol "${resolvedParsed.protocol}" is disallowed by GIT_ALLOW_PROTOCOL`
    }
  }
  return { allowed: true, protocol: resolvedParsed.protocol }
}

/** Thrown from a blobless read, or for a blob download the server refuses, to redo the read from a full download. */
export class PluginGitFullDownloadRequired extends Error {
  constructor(options?: ErrorOptions) {
    super('plugin Git read needs a full download', options)
  }
}

type PluginGitCommitReader<T> = (
  repository: string,
  commit: string,
  blobFetcher: PluginGitObjectFetcher | undefined
) => Promise<T>

/** Downloads one ref without a checkout, hands the exact commit to `read`, then deletes it.
 *  `blobless` leaves blobs on the remote until `read` asks for them through `blobFetcher`,
 *  which is absent when the download is not blobless (also when Git is too old for blob fetches). */
type ReadPluginGitCommitInput<U extends string = string> = {
  url: U
  ref: string
  workingDirectory: string
  maxDownloadBytes: number
  blobless?: boolean
}

export async function readPluginGitCommit<T>(
  input: ReadPluginGitCommitInput,
  read: PluginGitCommitReader<T>
): Promise<{ commit: string; value: T }> {
  const parsedUrl = parsePluginGitUrl(input.url)
  if (!parsedUrl) {
    throw new Error('plugin Git URL must use HTTPS or SSH')
  }
  const ref = input.ref.trim()
  if (PLUGIN_COMMIT_PATTERN.test(ref) && !SHA1_COMMIT_PATTERN.test(ref)) {
    throw new Error('SHA-256 plugin repositories are not supported')
  }
  // Why: a full ref is fetched as a refspec, where `:` or `*` would map or match other refs.
  if (ref.startsWith('refs/') && !isSafePluginGitRef(ref)) {
    throw new Error('invalid plugin Git ref')
  }
  if (input.blobless) {
    if (await gitSupportsBlobFetch()) {
      try {
        return await readPluginGitCommitOnce({ ...input, url: parsedUrl.gitUrl, ref }, read, true)
      } catch (error) {
        // Why: a server can accept a blobless clone yet refuse fetching blobs by id or by size,
        // and a read can need more blobs than it may fetch one round at a time.
        if (!(error instanceof PluginGitFullDownloadRequired)) {
          throw error
        }
        const detail =
          (error.cause ? readGitCommandFailureStderr(error.cause)?.trim() : null) ||
          errorMessage(error.cause ?? error)
        console.warn(`[plugins] falling back to full Git download for ${input.url}: ${detail}`)
      }
    } else {
      console.warn(
        `[plugins] skipping blobless Git fetch for ${input.url}: Git 2.29 or newer is required`
      )
    }
  }
  return readPluginGitCommitOnce({ ...input, url: parsedUrl.gitUrl, ref }, read, false)
}

async function readPluginGitCommitOnce<T>(
  input: ReadPluginGitCommitInput<PluginGitRemoteUrl>,
  read: PluginGitCommitReader<T>,
  blobless: boolean
): Promise<{ commit: string; value: T }> {
  const { ref } = input
  const exactCommit = PLUGIN_COMMIT_PATTERN.test(ref)
  // Why fetch a full ref: `clone --branch` takes only a short branch or tag name.
  const fetchesRevision = exactCommit || ref.startsWith('refs/')
  const temporaryRoot = await mkdtemp(join(tmpdir(), PLUGIN_GIT_CLONE_TEMP_PREFIX))
  const repository = join(temporaryRoot, 'repository')
  const hooks = join(temporaryRoot, 'no-hooks')
  const config = pluginGitConfigArgs(hooks)
  // Every download has the first one's cap: the poller measures the whole repository, so it bounds the total.
  const download = (args: readonly string[], cwd = repository, stdin?: string): Promise<void> =>
    runBoundedDownload([...config, ...args], cwd, repository, input.maxDownloadBytes, stdin)
  // Why only refusals a full download avoids: a transport, auth, timeout or size failure would fail
  // a full download too, and retrying it would repeat credential prompts and timeouts.
  const downloadOrRequireFull =
    (refusal: RegExp) =>
    (args: readonly string[], cwd = repository, stdin?: string): Promise<void> =>
      download(args, cwd, stdin).catch((error: unknown) => {
        throw refusal.test(readGitCommandFailureText(error))
          ? new PluginGitFullDownloadRequired({ cause: error })
          : error
      })
  // Why only filter refusals: a server that refuses the filter falls back to a full download, while
  // one that will not serve the ref refuses the full download the same way, so it fails at once.
  const firstDownload = blobless ? downloadOrRequireFull(FILTER_REFUSAL) : download
  const downloadBlobs = downloadOrRequireFull(BLOB_FETCH_REFUSAL)
  try {
    await mkdir(hooks)
    await mkdir(repository)
    if (fetchesRevision) {
      await runPluginGit([...config, 'init', '--quiet', '--template=', repository], temporaryRoot)
      await runPluginGit([...config, 'remote', 'add', 'origin', input.url], repository)
      await firstDownload(pluginGitFetchRevisionArgs(ref, blobless))
    } else {
      await firstDownload(
        pluginGitCloneArgs(input.url, ref, repository, blobless),
        input.workingDirectory
      )
    }
    const commit = await runPluginGit(
      ['rev-parse', '--verify', `${fetchesRevision ? 'FETCH_HEAD' : 'HEAD'}^{commit}`],
      repository
    )
    if (!SHA1_COMMIT_PATTERN.test(commit)) {
      throw new Error(
        PLUGIN_COMMIT_PATTERN.test(commit)
          ? 'SHA-256 plugin repositories are not supported'
          : 'Git resolved an invalid commit identity'
      )
    }
    if (exactCommit && commit !== ref) {
      throw new Error('Git fetched a different commit than requested')
    }
    const blobFetcher = blobless ? createBlobFetcher(repository, commit, downloadBlobs) : undefined
    const value = await read(repository, commit, blobFetcher)
    return { commit, value }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

/** A server refusing a partial-clone filter; Git's English wording, like Orca's other Git classifiers. */
const FILTER_REFUSAL = /filter '[^']*' not supported|did not send all necessary objects/

/** A server refusing a blob fetch by id or by size: wants by blob id are refused like unadvertised refs. */
const BLOB_FETCH_REFUSAL = new RegExp(
  `Server does not allow request for unadvertised object|upload-pack: not our ref|${FILTER_REFUSAL.source}`
)

const LIST_LOCAL_OBJECTS_ARGS = ['cat-file', '--batch-check=%(objectname)', '--batch-all-objects']

function createBlobFetcher(
  repository: string,
  commit: string,
  download: (args: readonly string[], cwd?: string, stdin?: string) => Promise<void>
): PluginGitObjectFetcher {
  // Listed from local packs, which never lazily fetches; a server that ignored the filter sent every blob.
  const listLocal = async (): Promise<Set<string>> =>
    new Set((await runPluginGit(LIST_LOCAL_OBJECTS_ARGS, repository)).split('\n'))
  let local: Set<string> | undefined
  let fetchedUpTo = 0
  const readMissing = async (
    objects: readonly string[]
  ): Promise<{ present: Set<string>; missing: string[] }> => {
    const present = (local ??= await listLocal())
    return { present, missing: [...new Set(objects)].filter((object) => !present.has(object)) }
  }
  const presentAmong = (objects: readonly string[], present: ReadonlySet<string>): Set<string> =>
    new Set(objects.filter((object) => present.has(object)))
  return {
    fetchObjects: async (objects) => {
      const { present, missing } = await readMissing(objects)
      if (missing.length > 0) {
        await download(PLUGIN_GIT_FETCH_OBJECTS_ARGS, repository, `${missing.join('\n')}\n`)
        for (const object of missing) {
          present.add(object)
        }
      }
      return new Set(objects).size - missing.length
    },
    fetchBlobsUpTo: async (objects, maxBytes) => {
      const { present, missing } = await readMissing(objects)
      if (missing.length === 0 || maxBytes <= fetchedUpTo) {
        return presentAmong(objects, present)
      }
      await download(pluginGitFetchBlobsUpToArgs(commit, maxBytes))
      fetchedUpTo = maxBytes
      local = await listLocal()
      return presentAmong(objects, local)
    }
  }
}

/** Writes one ref's exact files into an empty destination and returns its commit. */
export async function checkoutPluginGitSource(input: {
  url: string
  ref: string
  /** Plugin directory inside the repository; absent means the repository root. */
  path?: string
  destination: string
  workingDirectory: string
  maxDownloadBytes?: number
}): Promise<string> {
  await mkdir(input.destination, { recursive: true })
  if ((await readdir(input.destination)).length > 0) {
    throw new Error('plugin Git destination must be empty')
  }
  let blobless = false
  if (input.path !== undefined) {
    const transport = await resolvePluginGitBloblessTransport(input.url)
    blobless = transport.allowed
    if (!transport.allowed) {
      console.warn(`[plugins] skipping blobless Git fetch for ${input.url}: ${transport.reason}`)
    }
  }
  const { commit } = await readPluginGitCommit(
    {
      ...input,
      maxDownloadBytes: input.maxDownloadBytes ?? PLUGIN_GIT_DOWNLOAD_MAX_BYTES,
      // Why only nested sources: unrelated monorepo files never have to arrive.
      blobless
    },
    (repository, resolved, blobFetcher) =>
      materializePluginGitTree({
        repository,
        commit: resolved,
        destination: input.destination,
        ...(input.path ? { path: input.path } : {}),
        git: mainProcessGitBytes,
        ...(blobFetcher ? { blobFetcher } : {})
      })
  )
  return commit
}
