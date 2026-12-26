import type { GitHubHostAuthBatch } from '../../github/repositories/github-enterprise-repository'
import { parseHostedRemote, type HostedRemote } from './hosted-remote-url'
import { resolveEnterpriseGitHubRemote } from './enterprise-github-remote'
import { resolveSshAliasRemote } from './ssh-alias-remote'
import { parseGitRemoteFetchUrls } from '../../../shared/git/remotes/git-remote-url-index'
import { sourceRefsForTarget } from '../../../shared/git/branches/git-branch-cleanup-fetch'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { DEFAULT_BASE_REF_PROBES } from '../../../shared/git/refs/git-default-base-ref'
import { gitExecOptions, type LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { withRepositoryGitCause } from '../repository-git-cause'

type ExactRefRow = {
  symref: string
  upstreamRemote: string
  upstreamSource: string
  upstreamRef: string
  objectName: string
}

/** `atBranch` names the branch when `ref` is a commit linked in its place. */
type RemoteFileTarget = { remote: HostedRemote; ref: string; atBranch?: string }

const exactPattern = (ref: string) => `${ref.slice(0, -1)}[${ref.slice(-1)}]`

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

/** Links HEAD once a remote has it, else the upstream or default branch. A given `commit` never falls back to a branch. */
export async function getRemoteFileTarget(
  repoPath: string,
  options: LocalGitExecOptions,
  commit?: string
): Promise<RemoteFileTarget | null> {
  const controller = new AbortController()
  const deadline = Date.now() + 5_000
  const timer = setTimeout(() => controller.abort(), 5_000)
  let fallback: RemoteFileTarget | null = null
  const checkpoint = () => {
    if (controller.signal.aborted || Date.now() >= deadline) {
      controller.abort()
      throw new Error('Remote file target deadline exceeded')
    }
  }
  const run = async (argv: string[]): Promise<string> => {
    try {
      checkpoint()
      const { stdout } = await waitForPromiseWithSignal(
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
        ),
        controller.signal
      )
      return stdout
    } catch {
      return ''
    }
  }
  try {
    const urls = parseGitRemoteFetchUrls(await run(['remote', '-v']))
    const hostedRemotes = new Map<string, HostedRemote>()
    for (const [remote, url] of urls) {
      const hosted = parseHostedRemote(url)
      if (hosted) {
        hostedRemotes.set(remote, hosted)
      }
    }
    const resolveRemote = async (remote: string, lookup: typeof resolveSshAliasRemote) => {
      const hosted = await waitForPromiseWithSignal(
        lookup(repoPath, urls.get(remote) ?? '', options),
        controller.signal
      )
      if (hosted) {
        hostedRemotes.set(remote, hosted)
      }
    }
    // One at a time, so every host shares the first gh sign-in read.
    const resolveEnterprises = async (remotes: Iterable<string>) => {
      const authBatch: GitHubHostAuthBatch = new Map()
      for (const remote of remotes) {
        checkpoint()
        await resolveRemote(remote, (path, url, gitOptions) =>
          resolveEnterpriseGitHubRemote(path, url, gitOptions, authBatch)
        )
      }
    }
    // Beside a public forge, gh is asked only once an unresolved remote could change the link.
    const hasPublicRemote = hostedRemotes.size > 0
    if (!hasPublicRemote) {
      await resolveEnterprises(urls.keys())
    }
    const mappings = new Map<string, string[]>()
    for (const record of (
      await run(['config', '--null', '--get-regexp', '^remote\\..*\\.fetch$'])
    ).split('\0')) {
      checkpoint()
      const separator = record.indexOf('\n')
      const remote = record.slice(0, separator).match(/^remote\.(.*)\.fetch$/)?.[1]
      if (separator === -1 || !remote) {
        continue
      }
      const specs = mappings.get(remote) ?? []
      specs.push(record.slice(separator + 1))
      mappings.set(remote, specs)
    }
    const refs = new Map<string, ExactRefRow>()
    const target = (remote: string, ref: string, trackingRef?: string): RemoteFileTarget | null => {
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
    const owners = (ref: string) => {
      const matches: { remote: string; source: string }[] = []
      for (const [remote, specs] of mappings) {
        checkpoint()
        for (const source of sourceRefsForTarget(specs, ref, checkpoint)) {
          matches.push({ remote, source })
          if (matches.length > 1) {
            return matches
          }
        }
      }
      return matches
    }
    const mappedTarget = (ref: string, remote?: string) => {
      const matches = owners(ref)
      const match = matches.length === 1 ? matches[0] : undefined
      return match && (!remote || remote === match.remote) && match.source.startsWith('refs/heads/')
        ? target(match.remote, match.source.slice('refs/heads/'.length), ref)
        : null
    }
    const sha = (await run(['rev-parse', '--verify', `${commit ?? 'HEAD'}^{commit}`])).trim()
    const branch = (await run(['symbolic-ref', '--quiet', 'HEAD'])).trim()
    const readExact = async (candidates: string[]) => {
      const requested = new Set(candidates.filter((ref) => ref && !refs.has(ref)))
      const patterns: string[] = []
      for (const ref of requested) {
        checkpoint()
        patterns.push(exactPattern(ref))
      }
      if (!patterns.length) {
        return
      }
      const output = await run([
        'for-each-ref',
        '--format=%(refname)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(objectname)',
        ...patterns
      ])
      for (const row of output.trimEnd().split('\n')) {
        checkpoint()
        const [ref, symref, upstreamRemote, upstreamSource, upstreamRef, objectName] =
          row.split('\0')
        if (requested.has(ref)) {
          refs.set(ref, { symref, upstreamRemote, upstreamSource, upstreamRef, objectName })
        }
      }
    }
    const defaults: string[] = []
    for (const remote of urls.keys()) {
      checkpoint()
      defaults.push(`refs/remotes/${remote}/HEAD`)
    }
    await readExact([branch, ...defaults, ...DEFAULT_BASE_REF_PROBES.map(({ ref }) => ref)])
    const upstreamRef = refs.get(branch)?.upstreamRef ?? ''
    let upstreamRemote = refs.get(branch)?.upstreamRemote ?? ''
    let upstreamSource = refs.get(branch)?.upstreamSource ?? ''
    if (branch && !upstreamRef) {
      // No fetch mapping covers this branch (a bare clone has none), so only its config names the upstream.
      const section = branch.replace('refs/heads/', 'branch.')
      upstreamRemote = (await run(['config', '--get', `${section}.remote`])).trim()
      upstreamSource = (await run(['config', '--get', `${section}.merge`])).trim()
    }
    const preference = [...new Set([upstreamRemote, 'origin', ...urls.keys()])]
    const onlyRemote = urls.size === 1 ? [...urls.keys()][0] : ''
    const prepareFallback = () => {
      if (commit) {
        return target(onlyRemote, commit)
      }
      const upstream =
        upstreamRemote !== '.' && upstreamSource.startsWith('refs/heads/')
          ? target(upstreamRemote, upstreamSource.slice('refs/heads/'.length), upstreamRef)
          : null
      let selected = refs.has(upstreamRef) ? upstream : null
      for (const remote of ['origin', ...preference.filter((name) => name !== 'origin')]) {
        checkpoint()
        if (selected) {
          break
        }
        const symbolicTarget = refs.get(`refs/remotes/${remote}/HEAD`)?.symref
        if (symbolicTarget && refs.has(symbolicTarget)) {
          selected = mappedTarget(symbolicTarget, remote)
        }
        if (remote !== 'origin' || selected) {
          continue
        }
        // Preserve legacy origin guesses only under its ordinary branch mapping.
        const ordinary = mappings.get(remote)?.filter((spec) => !spec.startsWith('^'))
        if (
          ordinary?.length !== 1 ||
          ordinary[0].replace(/^\+/, '') !== 'refs/heads/*:refs/remotes/origin/*'
        ) {
          continue
        }
        for (const { ref } of DEFAULT_BASE_REF_PROBES) {
          if (!refs.has(ref)) {
            continue
          }
          const destination = ref.replace('refs/heads/', 'refs/remotes/origin/')
          selected = mappedTarget(destination, remote)
          if (selected) {
            break
          }
        }
      }
      // Without a tracking ref, nothing shows the upstream still exists, so a known default branch wins.
      if (!upstreamRef) {
        selected ??= upstream
      }
      // Hosts open their default branch at HEAD. Any other remote may be an unrelated repo, so never guess it.
      const hosted = [upstreamRemote, 'origin', onlyRemote].find((name) => hostedRemotes.has(name))
      return selected ?? (hosted === undefined ? null : target(hosted, 'HEAD'))
    }
    fallback = prepareFallback()
    await readExact([upstreamRef, ...defaults.map((ref) => refs.get(ref)?.symref ?? '')])
    fallback = prepareFallback()
    const destinations = trackingRefPatterns(mappings.values(), checkpoint)
    const containing =
      sha && destinations.size
        ? await run([
            'for-each-ref',
            `--contains=${sha}`,
            '--format=%(refname)%00%(symref)',
            ...destinations
          ])
        : ''
    const published = new Set<string>()
    for (const row of containing.trimEnd().split('\n')) {
      checkpoint()
      const [ref, symbolic] = row.split('\0')
      if (!ref || symbolic) {
        continue
      }
      const matches = owners(ref)
      if (matches.length === 1) {
        published.add(matches[0].remote)
      }
    }
    const publishedRemote = () =>
      preference.find((name) => published.has(name) && hostedRemotes.has(name))
    const select = () => {
      const remote = publishedRemote()
      return remote ? target(remote, sha) : prepareFallback()
    }
    fallback = select()
    // A stalled lookup must not cost a link that needs none, so ask only where the answer could change it.
    const undecidedRemotes = () => {
      const known = publishedRemote()
      return preference
        .slice(0, known ? preference.indexOf(known) : undefined)
        .filter(
          (name) =>
            urls.has(name) &&
            !hostedRemotes.has(name) &&
            (published.has(name) ||
              (!known &&
                (commit
                  ? name === onlyRemote
                  : !fallback || name === upstreamRemote || name === 'origin')))
        )
    }
    await Promise.all(undecidedRemotes().map((name) => resolveRemote(name, resolveSshAliasRemote)))
    fallback = select()
    if (hasPublicRemote) {
      await resolveEnterprises(undecidedRemotes())
    }
    return select()
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}
