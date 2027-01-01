import type { AgentSessionLaunchArgs } from '../agent-session-record'
import { isAgentCopyId } from '../../../agent-launch/catalog/agent-copy-id'

const MAX_LAUNCH_ARGS = 256
const MAX_LAUNCH_ARGS_BYTES = 16 * 1024

/** Arguments pinned on a record's first reservation, bounded before they are persisted. */
export function isAgentSessionLaunchArgs(value: unknown): value is AgentSessionLaunchArgs {
  return (
    Array.isArray(value) &&
    value.length <= MAX_LAUNCH_ARGS &&
    value.every((arg) => typeof arg === 'string' && !arg.includes('\0')) &&
    Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_LAUNCH_ARGS_BYTES
  )
}

/** A persisted record's launch setup: its pinned arguments and the agent copy it runs as, if any. */
export function isPersistedAgentSessionLaunchSetup(record: {
  launchArgs?: unknown
  agentCopy?: unknown
}): boolean {
  return (
    (record.launchArgs === undefined || isAgentSessionLaunchArgs(record.launchArgs)) &&
    (record.agentCopy === undefined || isAgentCopyId(record.agentCopy))
  )
}
