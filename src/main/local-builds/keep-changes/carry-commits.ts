import type { SourceBuild } from '#shared/updater/source-build'
import { KeepChangesStop } from './keep-changes-stop'
import {
  assertNotNewerThanRelease,
  fetchRelease,
  listOfficialTips,
  listOwnCommits,
  resolveSource,
  type OwnCommit,
  type SourceTips
} from './own-commits'
import { createUpdateFolder } from './update-folder'
import type { Job } from './update-state'

const carriedBy = ({ commit, later }: SourceTips, source: SourceBuild): string =>
  later?.head ?? (commit === source.commit ? (source.carried ?? commit) : commit)

/** Fetches the release, lists what to carry over and creates the folder, in that order. */
export async function prepareUpdate(
  job: Job,
  source: SourceBuild,
  signal: AbortSignal,
  onFetching: () => void
): Promise<Pick<Job, 'commits' | 'official' | 'carried'>> {
  const { checkout, version } = job
  const tips = await resolveSource(source, checkout, job.withoutUncommitted)
  onFetching()
  const release = await fetchRelease(checkout, version, signal)
  await assertNotNewerThanRelease(checkout, tips, release)
  const official = await listOfficialTips(checkout, tips, release, signal)
  const { commits, merges } = await listOwnCommits(checkout, tips, official)
  if (commits.length === 0) {
    throw new KeepChangesStop('no-changes')
  }
  if (merges.length > 0) {
    throw new KeepChangesStop('merge-commits', merges)
  }
  await createUpdateFolder(job, release, signal)
  return { commits, official, carried: carriedBy(tips, source) }
}

export type SourceChange = {
  commits: OwnCommit[]
  merges: string[]
  /** Commits the update does not hold yet. Empty when some were only dropped. */
  added: OwnCommit[]
  carried?: string
}

/** Null while the update holds exactly the user's commits of this moment. */
export async function compareWithSource(
  job: Job,
  source: SourceBuild
): Promise<SourceChange | null> {
  const tips = await resolveSource(source, job.checkout, job.withoutUncommitted, job.carried)
  const now = await listOwnCommits(job.checkout, tips, job.official)
  const known = new Set(job.commits?.map(({ id }) => id))
  const added = now.commits.filter(({ id }) => !known.has(id))
  return job.carried !== undefined && added.length === 0 && now.commits.length === known.size
    ? null
    : { ...now, added, carried: carriedBy(tips, source) }
}
