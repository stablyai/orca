import { isAgentHookInstallFailure } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus as Status } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  type AgentStatusHooksSettings,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'

export type AgentHookFailure = { status: Status; removing: boolean }

// Latest failed hook write per agent this session; that agent's next real outcome replaces it.
const failures = new Map<string, AgentHookFailure>()
type OutcomeListener = (agents: string[], row?: ReturnType<typeof hookRow>) => void
const listeners = new Set<OutcomeListener>()

/** Every attempted hook write lands here: Settings, runtime and CLI edits, and startup installs. */
export function recordAgentHookOutcomes(
  statuses: readonly Status[],
  operation: 'automatic' | 'enable' | 'remove',
  checkedRemoval?: string
): void {
  const removing = operation === 'remove'
  const agents: string[] = []
  for (const status of statuses) {
    // A skip changed nothing on disk, so an earlier failure still stands and no row needs a read.
    if (status.state === 'skipped') {
      continue
    }
    agents.push(status.agent)
    // Automatic installs can honor a deliberate opt-out by leaving the config empty.
    const refused =
      !removing &&
      status.state === 'not_installed' &&
      (operation === 'enable' || status.detail || status.componentError)
    if (isAgentHookInstallFailure(status) || refused) {
      failures.set(status.agent, { status, removing })
    } else {
      failures.delete(status.agent)
    }
  }
  if (!agents.length) {
    return
  }
  const [status] = statuses
  const row =
    statuses.length === 1 && status.agent === checkedRemoval
      ? hookRow(status, false, failures.get(status.agent))
      : undefined
  for (const listener of listeners) {
    listener(agents, row)
  }
}

function hookRow(status: Status, selected: boolean, failure?: AgentHookFailure) {
  const { agent, state, hasManagedEntries, managedHooksPresent } = status
  const present = state === 'installed' || (hasManagedEntries ?? managedHooksPresent)
  const leftover = present && !selected ? { status, removing: true } : undefined
  return { agent, present, failure: failure ?? leftover }
}

/** Failures that still describe disk: a failed install while the agent stays on, a failed removal while it stays off. */
export function readAgentHookFailures(settings: AgentStatusHooksSettings): AgentHookFailure[] {
  for (const { status, removing } of failures.values()) {
    if (removing === isAgentStatusHooksEnabledForAgent(settings, status.agent)) {
      failures.delete(status.agent)
    }
  }
  return [...failures.values()]
}

// Codex reads only the next launch home, but removal covers every account and shared hooks.
export function isCodexLaunchHomeAbsent(status: Status): boolean {
  return status.agent === 'codex' && status.state === 'not_installed' && !status.failureKind
}

/** An older read must never erase a write failure recorded while it was in flight. */
export function reconcileHookRow(live: Status, selected: boolean, previous?: AgentHookFailure) {
  const failure = failures.get(live.agent)
  if (!failure || failure.removing === selected) {
    return hookRow(live, selected)
  }
  const repaired = failure.removing
    ? live.state === 'not_installed' && !live.managedHooksPresent
    : live.state === 'installed' && live.managedHooksPresent
  const definitive = !live.failureKind && !live.componentError && !isCodexLaunchHomeAbsent(live)
  if (failure === previous && repaired && definitive) {
    failures.delete(live.agent)
    return hookRow(live, selected)
  }
  return hookRow(live, selected, failure)
}

export function onAgentHookOutcomes(listener: OutcomeListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
