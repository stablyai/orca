import { getOrcaUninstallStepStates } from '../../../../../../shared/uninstall/orca-uninstall-steps'
import {
  ORCA_UNINSTALL_STEPS,
  type OrcaUninstallAgentEntry,
  type OrcaUninstallEntryState,
  type OrcaUninstallHostEntry,
  type OrcaUninstallPlan,
  type OrcaUninstallRunStepArgs
} from '../../../../../../shared/uninstall/orca-uninstall-types'

export function isOrcaUninstallProblem(state: OrcaUninstallEntryState): boolean {
  return state === 'error' || state === 'needs-user'
}

export function countOrcaUninstallProblems(plan: OrcaUninstallPlan): number {
  return ORCA_UNINSTALL_STEPS.flatMap((step) => getOrcaUninstallStepStates(plan, step)).filter(
    isOrcaUninstallProblem
  ).length
}

/** Kept for a reason that can still clear (an agent that failed), not because another Orca build uses it. */
export function countOrcaUninstallPendingKept(plan: OrcaUninstallPlan): number {
  if (plan.otherOrcaBuildName) {
    return 0
  }
  return ORCA_UNINSTALL_STEPS.flatMap((step) => getOrcaUninstallStepStates(plan, step)).filter(
    (state) => state === 'kept-shared'
  ).length
}

/** The scripts stay while any agent still runs them; once a retry clears the last agent they can go. */
export function shouldRemoveHookScriptsAfterAgentRetry(plan: OrcaUninstallPlan): boolean {
  return (
    plan.otherOrcaBuildName === null &&
    plan.hookScripts !== null &&
    plan.hookScripts.state !== 'removed' &&
    plan.agents.every((entry) => entry.state === 'removed' || entry.state === 'kept-shared')
  )
}

// An entry the step ran on but the returned plan no longer lists is gone from disk.
function mergeById<T extends { state: OrcaUninstallEntryState }>(
  previous: T[],
  next: T[],
  idOf: (entry: T) => string,
  only: readonly string[] | undefined
): T[] {
  const nextById = new Map(next.map((entry) => [idOf(entry), entry]))
  return previous.map((entry) => {
    const id = idOf(entry)
    if (only && !only.includes(id)) {
      return entry
    }
    return nextById.get(id) ?? { ...entry, state: 'removed' }
  })
}

function mergeSimple<T extends { state: OrcaUninstallEntryState }>(
  previous: T | null,
  next: T | null
): T | null {
  if (!previous) {
    return null
  }
  return next ?? { ...previous, state: 'removed' }
}

const agentId = (entry: OrcaUninstallAgentEntry): string => entry.agent
const hostId = (entry: OrcaUninstallHostEntry): string => entry.hostId

/** Takes only the entries the step ran on, so a backend rescan can't drop rows the user is reading. */
export function mergeOrcaUninstallStepResult(
  previous: OrcaUninstallPlan,
  next: OrcaUninstallPlan,
  { step, only }: OrcaUninstallRunStepArgs
): OrcaUninstallPlan {
  switch (step) {
    case 'agent-hooks':
      return { ...previous, agents: mergeById(previous.agents, next.agents, agentId, only) }
    case 'cli-command':
      return { ...previous, cliCommand: mergeSimple(previous.cliCommand, next.cliCommand) }
    case 'background-service':
      return {
        ...previous,
        backgroundService: mergeSimple(previous.backgroundService, next.backgroundService)
      }
    case 'hook-scripts':
      return { ...previous, hookScripts: mergeSimple(previous.hookScripts, next.hookScripts) }
    case 'ssh-hosts':
      return { ...previous, hosts: mergeById(previous.hosts, next.hosts, hostId, only) }
    case 'terminal-daemon':
      return {
        ...previous,
        terminalDaemon: mergeSimple(previous.terminalDaemon, next.terminalDaemon)
      }
  }
}
