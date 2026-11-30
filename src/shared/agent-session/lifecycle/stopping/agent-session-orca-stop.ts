// The host records quit/update/crash/reboot on the cut-turn row for Continue. Unknown wire causes retain the row's words without a named cause.

/** `reboot`: the computer restarted, which ends even agents the terminal host keeps. */
export const AGENT_SESSION_ORCA_STOP_CAUSES = ['update', 'quit', 'crash', 'reboot'] as const
/** The row's presentation, so a client that re-words host rows it can't name passes it through. */
export const AGENT_SESSION_ORCA_STOP_PRESENTATION = 'orca-stop'
export type AgentSessionOrcaStopCause = (typeof AGENT_SESSION_ORCA_STOP_CAUSES)[number]
export type AgentSessionOrcaStop = { cause: AgentSessionOrcaStopCause }

export function isAgentSessionOrcaStopCause(value: unknown): value is AgentSessionOrcaStopCause {
  return AGENT_SESSION_ORCA_STOP_CAUSES.some((cause) => cause === value)
}

/** Nobody chose this stop, so no offer was recorded before it: startup records the cut itself. */
export function isUnplannedAgentSessionOrcaStop(
  cause: AgentSessionOrcaStopCause | null | undefined
): boolean {
  return cause === 'crash' || cause === 'reboot'
}

/** What a row stores: a reboot is written as a crash marked `machineRestarted`, so builds that
 *  don't know reboots still read a crash and keep offering Continue. */
export type AgentSessionOrcaStopRecord = {
  cause: Exclude<AgentSessionOrcaStopCause, 'reboot'>
  machineRestarted?: true
}

export function agentSessionOrcaStopRecord(
  cause: AgentSessionOrcaStopCause
): AgentSessionOrcaStopRecord {
  return cause === 'reboot' ? { cause: 'crash', machineRestarted: true } : { cause }
}

export function agentSessionOrcaStopCauseOf(
  record: AgentSessionOrcaStopRecord
): AgentSessionOrcaStopCause {
  return record.machineRestarted === true ? 'reboot' : record.cause
}

/** The stop a row states, when this build knows its cause. */
export function readAgentSessionOrcaStop(value: unknown): AgentSessionOrcaStop | undefined {
  const record = typeof value === 'object' && value !== null ? value : null
  const cause = record && 'cause' in record ? record.cause : undefined
  if (
    cause === 'crash' &&
    record &&
    'machineRestarted' in record &&
    record.machineRestarted === true
  ) {
    return { cause: 'reboot' }
  }
  return isAgentSessionOrcaStopCause(cause) ? { cause } : undefined
}
