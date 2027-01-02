import type { GitHubHostAuthBatch } from '../../github/repositories/github-enterprise-repository'
import type { HostedRemote } from './hosted-remote-url'
import {
  createDeadlineGit,
  readExactRefs,
  readFetchSpecs,
  readHostedRemotes,
  readTrackingRefsContaining,
  type DeadlineGit,
  type ExactRefRow
} from './remote-file-target-reads'
import { resolveSelfHostedRemote, type WebRemoteOptions } from './self-hosted-remote'
import { resolveSshAliasRemote } from './ssh-alias-remote'
import { parseGitRemoteFetchUrls } from '#shared/git/remotes/git-remote-url-index'
import { sourceRefsForTarget } from '#shared/git/branches/git-branch-cleanup-fetch'
import { DEFAULT_BASE_REF_PROBES } from '#shared/git/refs/git-default-base-ref'

const REMOTE_FILE_TARGET_TIMEOUT_MS = 5_000
const ORIGIN_DEFAULT_REFS = DEFAULT_BASE_REF_PROBES.map(({ ref }) => ref).filter((ref) =>
  ref.startsWith('refs/remotes/origin/')
)

/** `atBranch` names the branch when `ref` is a commit linked in its place. */
type RemoteFileTarget = { remote: HostedRemote; ref: string; atBranch?: string }

type CloneRemotes = {
  checkpoint: () => void
  urls: ReadonlyMap<string, string>
  hostedRemotes: Map<string, HostedRemote>
  fetchSpecs: ReadonlyMap<string, string[]>
  refs: Map<string, ExactRefRow>
}

type Upstream = { remote: string; source: string; trackingRef: string }

/** Links HEAD once a remote has it, else the upstream or default branch. A given `commit` never falls back to a branch. */
export async function getRemoteFileTarget(
  repoPath: string,
  options: WebRemoteOptions,
  commit?: string,
  timeoutMs = REMOTE_FILE_TARGET_TIMEOUT_MS
): Promise<RemoteFileTarget | null> {
  const git = createDeadlineGit(repoPath, options, timeoutMs)
  let fallback: RemoteFileTarget | null = null
  try {
    const urls = parseGitRemoteFetchUrls(await git.run(['remote', '-v']))
    const authBatch: GitHubHostAuthBatch = new Map()
    const clone: CloneRemotes = {
      checkpoint: git.checkpoint,
      urls,
      hostedRemotes: await readHostedRemotes(git, repoPath, options, urls, authBatch),
      fetchSpecs: await readFetchSpecs(git),
      refs: new Map()
    }
    const sha = (await git.run(['rev-parse', '--verify', `${commit ?? 'HEAD'}^{commit}`])).trim()
    // For commits, only a tie between two non-origin remotes needs the branch's upstream.
    const needBranch = !commit || [...urls.keys()].filter((name) => name !== 'origin').length > 1
    const branch = needBranch ? (await git.run(['symbolic-ref', '--quiet', 'HEAD'])).trim() : ''
    const remoteHeads = [...urls.keys()].map((remote) => `refs/remotes/${remote}/HEAD`)
    await readExactRefs(
      git,
      clone.refs,
      commit ? [branch] : [branch, ...remoteHeads, ...ORIGIN_DEFAULT_REFS]
    )
    const upstream = await readUpstream(git, clone.refs, branch)
    // Keep origin for shared commits. File links follow the checked-out branch.
    const preferred = commit ? ['origin', upstream.remote] : [upstream.remote, 'origin']
    const preference = [...new Set([...preferred, ...urls.keys()])]
    const onlyRemote = urls.size === 1 ? [...urls.keys()][0] : ''
    // An unrelated remote's default branch must not replace origin's, but may be all there is.
    const defaultRemotes = () => {
      const known = ['origin', upstream.remote].filter((name) => clone.hostedRemotes.has(name))
      return known.length > 0 ? known : preference
    }
    const unpublishedTarget = () =>
      commit
        ? linkTarget(clone, onlyRemote, commit)
        : branchTarget(clone, upstream, defaultRemotes(), onlyRemote)

    fallback = unpublishedTarget()
    if (!commit) {
      await readExactRefs(git, clone.refs, [
        upstream.trackingRef,
        ...remoteHeads.map((ref) => clone.refs.get(ref)?.symref ?? '')
      ])
      fallback = unpublishedTarget()
    }

    const published = new Set<string>()
    for (const ref of await readTrackingRefsContaining(git, clone.fetchSpecs, sha)) {
      const sources = fetchSourcesOf(clone, ref)
      if (sources.length === 1) {
        published.add(sources[0].remote)
      }
    }
    const publishedRemote = () =>
      preference.find((name) => published.has(name) && clone.hostedRemotes.has(name))
    const select = () => {
      const remote = publishedRemote()
      return remote ? linkTarget(clone, remote, sha) : unpublishedTarget()
    }
    fallback = select()

    // A stalled ssh or gh lookup must not cost a link that needs neither, so ask only where the answer could change it.
    const contenders = () => {
      const known = publishedRemote()
      return preference
        .slice(0, known ? preference.indexOf(known) : undefined)
        .filter(
          (name) =>
            urls.has(name) &&
            !clone.hostedRemotes.has(name) &&
            (published.has(name) ||
              (!known &&
                (commit
                  ? name === onlyRemote
                  : !fallback || name === upstream.remote || name === 'origin')))
        )
    }
    await git.waitFor(
      Promise.all(
        contenders().map(async (remote) => {
          const hosted = await resolveSshAliasRemote(repoPath, urls.get(remote) ?? '', options)
          if (hosted) {
            clone.hostedRemotes.set(remote, hosted)
          }
        })
      )
    )
    fallback = select()

    for (const remote of contenders()) {
      git.checkpoint()
      const hosted = await git.waitFor(
        resolveSelfHostedRemote(repoPath, remote, urls.get(remote) ?? '', options, authBatch)
      )
      if (hosted) {
        clone.hostedRemotes.set(remote, hosted)
        fallback = select()
        if (published.has(remote)) {
          break
        }
      }
    }
    return fallback
  } catch {
    return fallback
  } finally {
    git.dispose()
  }
}

async function readUpstream(
  git: DeadlineGit,
  refs: ReadonlyMap<string, ExactRefRow>,
  branch: string
): Promise<Upstream> {
  const row = refs.get(branch)
  if (branch && !row?.upstreamRef) {
    // No fetch mapping covers this branch (a bare clone has none), so only its config names the upstream.
    const section = branch.replace('refs/heads/', 'branch.')
    return {
      remote: (await git.run(['config', '--get', `${section}.remote`])).trim(),
      source: (await git.run(['config', '--get', `${section}.merge`])).trim(),
      trackingRef: ''
    }
  }
  return {
    remote: row?.upstreamRemote ?? '',
    source: row?.upstreamSource ?? '',
    trackingRef: row?.upstreamRef ?? ''
  }
}

function linkTarget(
  { hostedRemotes, refs }: CloneRemotes,
  remote: string,
  ref: string,
  trackingRef?: string
): RemoteFileTarget | null {
  const hosted = hostedRemotes.get(remote)
  if (!hosted) {
    return null
  }
  if (hosted.provider !== 'bitbucket' || !ref.includes('/')) {
    return { remote: hosted, ref }
  }
  // Bitbucket's /src/<commitish>/ splits at slashes, even encoded ones, so link the pushed commit.
  const pushedSha = trackingRef && refs.get(trackingRef)?.objectName
  return pushedSha ? { remote: hosted, ref: pushedSha, atBranch: ref } : null
}

/** The remote refs whose fetch writes `trackingRef`; stops at two, since only a lone one is usable. */
function fetchSourcesOf({ checkpoint, fetchSpecs }: CloneRemotes, trackingRef: string) {
  const sources: { remote: string; source: string }[] = []
  for (const [remote, specs] of fetchSpecs) {
    checkpoint()
    for (const source of sourceRefsForTarget(specs, trackingRef, checkpoint)) {
      sources.push({ remote, source })
      if (sources.length > 1) {
        return sources
      }
    }
  }
  return sources
}

function trackedBranchTarget(
  clone: CloneRemotes,
  trackingRef: string,
  remote: string
): RemoteFileTarget | null {
  const sources = fetchSourcesOf(clone, trackingRef)
  const only = sources.length === 1 ? sources[0] : undefined
  return only && remote === only.remote && only.source.startsWith('refs/heads/')
    ? linkTarget(clone, remote, only.source.slice('refs/heads/'.length), trackingRef)
    : null
}

/** The upstream branch, else a remote's default branch, else a host's own HEAD. */
function branchTarget(
  clone: CloneRemotes,
  upstream: Upstream,
  defaultRemotes: string[],
  onlyRemote: string
): RemoteFileTarget | null {
  const upstreamTarget =
    upstream.remote !== '.' && upstream.source.startsWith('refs/heads/')
      ? linkTarget(
          clone,
          upstream.remote,
          upstream.source.slice('refs/heads/'.length),
          upstream.trackingRef
        )
      : null
  clone.checkpoint()
  if (upstreamTarget && clone.refs.has(upstream.trackingRef)) {
    return upstreamTarget
  }
  const defaultTarget = defaultBranchTarget(clone, defaultRemotes)
  if (defaultTarget) {
    return defaultTarget
  }
  // Without a tracking ref, nothing shows the upstream still exists, so a known default branch wins.
  if (upstreamTarget && !upstream.trackingRef) {
    return upstreamTarget
  }
  // Hosts open their default branch at HEAD. Any other remote may be an unrelated repo, so never guess it.
  const hosted = [upstream.remote, 'origin', onlyRemote].find((name) =>
    clone.hostedRemotes.has(name)
  )
  return hosted === undefined ? null : linkTarget(clone, hosted, 'HEAD')
}

function defaultBranchTarget(
  clone: CloneRemotes,
  defaultRemotes: string[]
): RemoteFileTarget | null {
  for (const remote of defaultRemotes) {
    clone.checkpoint()
    const remoteHead = clone.refs.get(`refs/remotes/${remote}/HEAD`)?.symref
    const target =
      (remoteHead && clone.refs.has(remoteHead)
        ? trackedBranchTarget(clone, remoteHead, remote)
        : null) ?? (remote === 'origin' ? guessedOriginDefault(clone) : null)
    if (target) {
      return target
    }
  }
  return null
}

/** Preserves legacy origin guesses only under its ordinary branch mapping. */
function guessedOriginDefault(clone: CloneRemotes): RemoteFileTarget | null {
  const ordinary = clone.fetchSpecs.get('origin')?.filter((spec) => !spec.startsWith('^'))
  if (
    ordinary?.length !== 1 ||
    ordinary[0].replace(/^\+/, '') !== 'refs/heads/*:refs/remotes/origin/*'
  ) {
    return null
  }
  for (const ref of ORIGIN_DEFAULT_REFS) {
    const target = clone.refs.has(ref) ? trackedBranchTarget(clone, ref, 'origin') : null
    if (target) {
      return target
    }
  }
  return null
}
