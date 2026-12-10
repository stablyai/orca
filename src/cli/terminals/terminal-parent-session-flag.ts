import type { readReachableCliStatus } from '../runtime/status/reachable-cli-status'
import { getRequiredStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { TERMINAL_CREATE_PARENT_SESSION_RUNTIME_CAPABILITY } from '../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import {
  parseOrcaSessionReference,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'

export function resolveParentSessionFlag(
  flags: Map<string, string | boolean>
): OrcaSessionId | undefined {
  if (!flags.has('parent-session')) {
    return undefined
  }
  const raw = getRequiredStringFlag(flags, 'parent-session').trim()
  if (raw.toLowerCase() === 'auto') {
    const fromEnv = process.env.ORCA_AGENT_SESSION_ID?.trim()
    if (!fromEnv) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--parent-session auto requires ORCA_AGENT_SESSION_ID in the environment'
      )
    }
    const parsedEnv = parseOrcaSessionReference(fromEnv)
    if (!parsedEnv) {
      throw new RuntimeClientError(
        'invalid_argument',
        `ORCA_AGENT_SESSION_ID (${fromEnv}) is not a valid Orca session ID`
      )
    }
    return parsedEnv
  }
  const parsed = parseOrcaSessionReference(raw)
  if (!parsed) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--parent-session must be an Orca session ID, orca_session_id:<id>, or auto'
    )
  }
  return parsed
}

export function assertParentSessionCapability(
  status: Awaited<ReturnType<typeof readReachableCliStatus>>,
  action: 'create' | 'list'
): void {
  if (!status.result.runtime.reachable) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      action === 'create'
        ? 'Orca could not verify --parent-session support on the execution host, so no terminal was created. Wait for the execution host to become reachable and retry.'
        : 'Orca could not verify --parent-session support on the execution host. Wait for the execution host to become reachable and retry.'
    )
  }
  if (
    status.result.runtime.capabilities?.includes(
      TERMINAL_CREATE_PARENT_SESSION_RUNTIME_CAPABILITY
    ) !== true
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      action === 'create'
        ? 'This Orca host does not support --parent-session, and would silently create an unowned terminal instead. No terminal was created; update Orca on the execution host.'
        : 'This Orca host does not support --parent-session filtering on terminal list, and would return unfiltered terminals instead. Update Orca on the execution host.'
    )
  }
}
