import { isAgentHookInstallFailure } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  type AgentStatusHooksSettings,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'

export type AgentHookFailure = { status: AgentHookInstallStatus; removing: boolean }

// Latest failed hook write per agent this session; that agent's next real outcome replaces it.
const failures = new Map<string, AgentHookFailure>()
type RemovalRow = { agent: string; present: boolean; failure: AgentHookFailure | undefined }
type OutcomeListener = (agents: string[], row?: RemovalRow) => void
const listeners = new Set<OutcomeListener>()

/** Every attempted hook write lands here: Settings, runtime and CLI edits, and startup installs. */
export function recordAgentHookOutcomes(
  statuses: readonly AgentHookInstallStatus[],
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
  if (agents.length) {
    const status =
      checkedRemoval && statuses.length === 1 && statuses[0].agent === checkedRemoval
        ? statuses[0]
        : undefined
    const row = status && {
      agent: status.agent,
      present: status.managedHooksPresent,
      failure:
        failures.get(status.agent) ??
        (status.managedHooksPresent ? { status, removing: true } : undefined)
    }
    for (const listener of listeners) {
      listener(agents, row)
    }
  }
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
export function isCodexLaunchHomeAbsent(status: AgentHookInstallStatus): boolean {
  return status.agent === 'codex' && status.state === 'not_installed' && !status.failureKind
}

/** An older read must never erase a write failure recorded while it was in flight. */
export function reconcileAgentHookFailure(
  live: AgentHookInstallStatus,
  selected: boolean,
  previous: AgentHookFailure | undefined
) {
  const failure = failures.get(live.agent)
  if (!failure || failure.removing === selected) {
    return undefined
  }
  if (failure !== previous) {
    return failure
  }
  if (
    !live.failureKind &&
    !live.componentError &&
    !isCodexLaunchHomeAbsent(live) &&
    (failure.removing
      ? live.state === 'not_installed' && !live.managedHooksPresent
      : live.state === 'installed' && live.managedHooksPresent)
  ) {
    failures.delete(live.agent)
    return undefined
  }
  return failure
}

export function onAgentHookOutcomes(listener: OutcomeListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
