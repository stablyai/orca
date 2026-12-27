import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { GitHubHostAuthBatch } from '../../github/repositories/github-enterprise-repository'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { gitExecOptions, type LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import { withRepositoryGitCause } from '../repository-git-cause'
import { resolveEnterpriseGitHubRemote } from './enterprise-github-remote'
import { parseHostedRemote, type HostedRemote } from './hosted-remote-url'

/** Git reads that share one deadline. A failed read is empty; `checkpoint` throws once time is up. */
export type DeadlineGit = {
  checkpoint: () => void
  run: (argv: string[]) => Promise<string>
  waitFor: <T>(work: Promise<T>) => Promise<T>
}

export function createDeadlineGit(
  repoPath: string,
  options: LocalGitExecOptions,
  timeoutMs: number
): DeadlineGit & { dispose: () => void } {
  const controller = new AbortController()
  const deadline = Date.now() + timeoutMs
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const checkpoint = () => {
    if (controller.signal.aborted || Date.now() >= deadline) {
      controller.abort()
      throw new Error('Remote file target deadline exceeded')
    }
  }
  const waitFor = <T>(work: Promise<T>) => waitForPromiseWithSignal(work, controller.signal)
  const run = async (argv: string[]): Promise<string> => {
    try {
      checkpoint()
      const { stdout } = await waitFor(
        withRepositoryGitCause(
          repoPath,
          options,
          { family: 'refs', reason: 'remote-probe', cache: 'uncached' },
          () =>
            gitExecFileAsync(argv, {
              ...gitExecOptions(repoPath, options),
              signal: controller.signal,
              timeout: Math.max(1, deadline - Date.now()),
              maxBuffer: 1024 * 1024
            })
        )
      )
      return stdout
    } catch {
      return ''
    }
  }
  return { checkpoint, run, waitFor, dispose: () => clearTimeout(timer) }
}

export async function readHostedRemotes(
  git: DeadlineGit,
  repoPath: string,
  options: LocalGitExecOptions,
  urls: ReadonlyMap<string, string>
): Promise<Map<string, HostedRemote>> {
  const hostedRemotes = new Map<string, HostedRemote>()
  for (const [remote, url] of urls) {
    const hosted = parseHostedRemote(url)
    if (hosted) {
      hostedRemotes.set(remote, hosted)
    }
  }
  // Public forges never pay for the gh sign-in probe.
  if (hostedRemotes.size === 0) {
    const authBatch: GitHubHostAuthBatch = new Map()
    for (const [remote, url] of urls) {
      git.checkpoint()
      const enterprise = await git.waitFor(
        resolveEnterpriseGitHubRemote(repoPath, url, options, authBatch)
      )
      if (enterprise) {
        hostedRemotes.set(remote, enterprise)
      }
    }
  }
  return hostedRemotes
}

/** Each remote's fetch refspecs. */
export async function readFetchSpecs(git: DeadlineGit): Promise<Map<string, string[]>> {
  const fetchSpecs = new Map<string, string[]>()
  const config = await git.run(['config', '--null', '--get-regexp', '^remote\\..*\\.fetch$'])
  for (const record of config.split('\0')) {
    git.checkpoint()
    const separator = record.indexOf('\n')
    const remote = record.slice(0, separator).match(/^remote\.(.*)\.fetch$/)?.[1]
    if (separator === -1 || !remote) {
      continue
    }
    const specs = fetchSpecs.get(remote) ?? []
    specs.push(record.slice(separator + 1))
    fetchSpecs.set(remote, specs)
  }
  return fetchSpecs
}

export type ExactRefRow = {
  symref: string
  upstreamRemote: string
  upstreamSource: string
  upstreamRef: string
  objectName: string
}

// Git's [x] matches one byte, so bracket the last ASCII letter or digit, never part of a multibyte character.
const exactPattern = (ref: string) => ref.replace(/([A-Za-z0-9])([^A-Za-z0-9]*)$/, '[$1]$2')

/** Adds the candidates that exist to `refs`. */
export async function readExactRefs(
  git: DeadlineGit,
  refs: Map<string, ExactRefRow>,
  candidates: string[]
): Promise<void> {
  const requested = new Set(candidates.filter((ref) => ref && !refs.has(ref)))
  const patterns: string[] = []
  for (const ref of requested) {
    git.checkpoint()
    patterns.push(exactPattern(ref))
  }
  if (!patterns.length) {
    return
  }
  const output = await git.run([
    'for-each-ref',
    '--format=%(refname)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(objectname)',
    ...patterns
  ])
  for (const row of output.trimEnd().split('\n')) {
    git.checkpoint()
    const [ref, symref, upstreamRemote, upstreamSource, upstreamRef, objectName] = row.split('\0')
    if (requested.has(ref)) {
      refs.set(ref, { symref, upstreamRemote, upstreamSource, upstreamRef, objectName })
    }
  }
}

function trackingRefPatterns(fetchSpecs: Iterable<string[]>, checkpoint: () => void): Set<string> {
  const destinations = new Set<string>()
  for (const specs of fetchSpecs) {
    for (const spec of specs) {
      checkpoint()
      const destination = spec.replace(/^\+/, '').split(':')[1]
      if (!destination?.startsWith('refs/')) {
        continue
      }
      const star = destination.indexOf('*')
      // Refspec captures may cross slashes; Git's query wildcards cannot.
      destinations.add(
        star === -1
          ? exactPattern(destination)
          : destination.slice(0, destination.lastIndexOf('/', star) + 1)
      )
    }
  }
  return destinations
}

/** The tracking refs whose history already includes `sha`. */
export async function readTrackingRefsContaining(
  git: DeadlineGit,
  fetchSpecs: ReadonlyMap<string, string[]>,
  sha: string
): Promise<string[]> {
  const destinations = trackingRefPatterns(fetchSpecs.values(), git.checkpoint)
  const containing =
    sha && destinations.size
      ? await git.run([
          'for-each-ref',
          `--contains=${sha}`,
          '--format=%(refname)%00%(symref)',
          ...destinations
        ])
      : ''
  const refs: string[] = []
  for (const row of containing.trimEnd().split('\n')) {
    git.checkpoint()
    const [ref, symbolic] = row.split('\0')
    if (ref && !symbolic) {
      refs.push(ref)
    }
  }
  return refs
}
