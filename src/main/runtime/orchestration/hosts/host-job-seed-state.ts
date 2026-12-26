import type { PoolJobSeed } from './host-job-pool-worktree'

/** A job whose pod clones its repo before the job runs: what, where, since when. */
export type JobSeed = PoolJobSeed & { environmentId: string; since: string }

// In memory: after a restart the job's launch finds the worktree or fails saying it is missing.
const seeds = new Map<string, JobSeed>()

export function noteJobSeed(jobId: string, seed: JobSeed): void {
  seeds.set(jobId, seed)
}

export function jobSeed(jobId: string): JobSeed | null {
  return seeds.get(jobId) ?? null
}

export function endJobSeed(jobId: string): void {
  seeds.delete(jobId)
}

/** The repos clones on a host are fetching now, for the credential gateway's host-git scope. */
export function seedingHostRepos(environmentId: string): string[] {
  return [...seeds.values()].filter((s) => s.environmentId === environmentId).map((s) => s.hostRepo)
}
