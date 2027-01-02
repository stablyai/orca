import type { SourceBuild } from '#shared/updater/source-build'
import { git, lastLine, lines, succeeds } from './git-commands'
import { KeepChangesStop } from './keep-changes-stop'

const OFFICIAL_REPOSITORY = 'https://github.com/stablyai/orca.git'
const OFFICIAL_MAIN_REF = 'refs/orca-update/main'

export type OwnCommit = { id: string; subject: string }

/** Where the user's commits end. */
type SourceTips = {
  head: string
  commit: string
  /** Commits the user added to their own branch after an earlier update moved it up to `since`. */
  later?: { since: string; head: string }
}

/** Finds the commits to carry over, or stops when the checkout cannot supply every change. */
export async function resolveSource(
  source: SourceBuild,
  checkout: string,
  withoutUncommitted: boolean,
  preparedHead?: string
): Promise<SourceTips> {
  const head = await git(checkout, ['rev-parse', '--verify', 'HEAD']).catch(() => null)
  if (!head) {
    throw new KeepChangesStop('source-missing', [checkout])
  }
  const contains = (commit: string): Promise<boolean> =>
    succeeds(checkout, ['merge-base', '--is-ancestor', commit, head])
  // Commits made on top of the build belong to the user too, such as edits that were uncommitted then.
  const builtOn = await contains(source.commit)
  if (!withoutUncommitted) {
    const status = lines(await git(checkout, ['status', '--porcelain']))
    if (status.length > 0) {
      throw new KeepChangesStop(
        'uncommitted-changes',
        status.map((line) => line.replace(/^.{1,2}\s+/, ''))
      )
    }
    if (source.uncommitted && !(builtOn && head !== source.commit)) {
      throw new KeepChangesStop('uncommitted-changes')
    }
  }
  if (preparedHead && preparedHead !== head && !(await contains(preparedHead))) {
    throw new KeepChangesStop('source-missing', [checkout])
  }
  if (builtOn) {
    return { head, commit: head }
  }
  // Never fall back to the old package after a rewrite or an unrelated branch switch.
  const since = source.carried
  if (
    !since ||
    !(await contains(since)) ||
    !(await succeeds(checkout, ['cat-file', '-e', `${source.commit}^{commit}`]))
  ) {
    throw new KeepChangesStop('source-missing', [checkout])
  }
  return { head, commit: source.commit, ...(since !== head ? { later: { since, head } } : {}) }
}

const releaseRef = (version: string): string => `refs/orca-update/v${version}`

/** Fetches into private refs, so the user's tags and branches stay as they are. */
export async function fetchRelease(
  checkout: string,
  version: string,
  signal: AbortSignal
): Promise<string> {
  try {
    await git(
      checkout,
      [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        OFFICIAL_REPOSITORY,
        `+refs/tags/v${version}:${releaseRef(version)}`,
        `+refs/heads/main:${OFFICIAL_MAIN_REF}`
      ],
      signal
    )
  } catch (error) {
    throw new KeepChangesStop('fetch-failed', [lastLine(error)])
  }
  return git(checkout, ['rev-parse', `${releaseRef(version)}^{commit}`])
}

/** Stops for apps built from `main` after the release branched off: updating would be a downgrade. */
export async function assertNotNewerThanRelease(
  checkout: string,
  { commit, later }: SourceTips,
  release: string
): Promise<void> {
  for (const tip of later ? [commit, later.head] : [commit]) {
    const base = await git(checkout, ['merge-base', tip, OFFICIAL_MAIN_REF])
    const newer = await git(checkout, ['rev-list', '--count', base, '--not', release])
    if (newer !== '0') {
      throw new KeepChangesStop('newer-than-release', [newer])
    }
  }
}

/** Commits that are not the user's. Older release commits sit on their own branches, not on main. */
export async function listOfficialTips(
  checkout: string,
  { commit }: SourceTips,
  release: string,
  signal: AbortSignal
): Promise<string[]> {
  const official = [await git(checkout, ['rev-parse', OFFICIAL_MAIN_REF]), release]
  let tagged: Set<string>
  try {
    const remote = await git(checkout, ['ls-remote', '--tags', OFFICIAL_REPOSITORY, 'v*'], signal)
    tagged = new Set(lines(remote).map((line) => line.slice(0, 40)))
  } catch (error) {
    throw new KeepChangesStop('fetch-failed', [lastLine(error)])
  }
  const candidates = lines(await git(checkout, ['rev-list', commit, '--not', ...official]))
  return [...official, ...candidates.filter((id) => tagged.has(id))]
}

/** The user's own commits, oldest first. Works offline, so it can be repeated at any time. */
export async function listOwnCommits(
  checkout: string,
  { commit, later }: SourceTips,
  official: readonly string[]
): Promise<{ commits: OwnCommit[]; merges: string[] }> {
  const ranges = [[commit, '--not', ...official]]
  if (later) {
    ranges.push([later.head, '--not', later.since, ...official])
  }
  const commits: OwnCommit[] = []
  const merges: string[] = []
  for (const range of ranges) {
    const log = await git(checkout, [
      'log',
      '--topo-order',
      '--reverse',
      '--format=%H%x09%P%x09%s',
      ...range
    ])
    for (const line of lines(log)) {
      const [id = '', parents = '', ...subject] = line.split('\t')
      commits.push({ id, subject: subject.join('\t') || id.slice(0, 12) })
      if (parents.includes(' ')) {
        merges.push(subject.join('\t'))
      }
    }
  }
  return { commits, merges }
}
