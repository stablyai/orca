import type { HostJob } from '../../../../shared/orchestration/hosts/host-job-contract'
import type { FleetHostJob } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { jobSeed } from '../hosts/host-job-seed-state'

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
// Shown words are an allowlist shape, not a denylist: a plain program path and a short
// lowercase subcommand. Quotes, assignments, URLs and anything token-like never match.
const PROGRAM = /^[\w./-]{1,64}$/
const SUBCOMMAND = /^[a-z][a-z-]{0,15}$/

/** The program's name and a plain subcommand ("pnpm test"); everything else is "…". Command
 *  lines can carry inline secrets, and the snapshot reaches the phone. */
export function redactJobCommand(command: string): string {
  const words = command.trim().split(/\s+/).filter(Boolean)
  const start = words.findIndex((word) => !ENV_ASSIGNMENT.test(word))
  const program = start === -1 ? undefined : words[start]
  if (!program || !PROGRAM.test(program)) {
    return words.length > 0 ? '…' : ''
  }
  const name = program.split('/').pop() || program
  const first = words[start + 1]
  const shown = first && SUBCOMMAND.test(first) ? `${name} ${first}` : name
  const rest = words.length - start - (shown === name ? 1 : 2)
  return rest > 0 ? `${shown} …` : shown
}

export function fleetJobView(job: HostJob): FleetHostJob {
  return {
    jobId: job.jobId,
    command: redactJobCommand(job.command),
    state: job.state,
    createdAt: job.createdAt,
    // The pod clones the job's repo before it runs (the host repo name, no path).
    ...(jobSeed(job.jobId) ? { seeding: jobSeed(job.jobId)!.hostRepo } : {})
  }
}
