import { createHash } from 'node:crypto'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationSessionCaller } from '../../runtime/orchestration/addressing/orchestration-caller-identity'

/** The coordinator an automation's fleet runs start as: one per automation, so its runs share a
 *  Run and their workers' mail comes home to one address nobody else uses. */
const FLEET_SESSION_PREFIX = 'afleet_'

export function isAutomationFleetSessionId(sessionId: string): boolean {
  return sessionId.startsWith(FLEET_SESSION_PREFIX)
}

export function automationFleetSessionId(automationId: string): OrcaSessionId {
  const id = `${FLEET_SESSION_PREFIX}${createHash('sha256').update(`automation\n${automationId}`).digest('hex').slice(0, 32)}`
  if (!isOrcaSessionId(id)) {
    throw new Error(`Not an Orca session id: ${id}`)
  }
  return id
}

export function automationFleetCaller(
  automationId: string,
  workspaceId: string
): OrchestrationSessionCaller {
  const sessionId = automationFleetSessionId(automationId)
  return Object.freeze({
    address: formatOrcaSessionAddress(sessionId),
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: sessionId,
    sessionId,
    workspaceId
  })
}
