import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseAdmitsWriter } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'

// Process-local key so session IDs alone cannot authorize privileged handoffs.
const RUNTIME_SESSION_CALLER_SECRET = randomBytes(32)

export function deriveAgentSessionCallerToken(sessionId: string, spawnToken: string): string {
  return createHmac('sha256', RUNTIME_SESSION_CALLER_SECRET)
    .update(`orca-session-caller-v1\0${sessionId}\0${spawnToken}`)
    .digest('base64url')
}

export function verifyAgentSessionCallerToken(
  sessionId: string,
  spawnToken: string,
  presentedToken: string | undefined
): boolean {
  const actual = presentedToken?.trim()
  if (!actual || !spawnToken) {
    return false
  }
  const expected = deriveAgentSessionCallerToken(sessionId, spawnToken)
  const expectedBuf = Buffer.from(expected)
  const actualBuf = Buffer.from(actual)
  return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf)
}

export function resolveLiveSessionLeaseProof(
  sessionId: string,
  record: AgentSessionRecord,
  presentedToken: string | undefined
): Readonly<{ fence: number; spawnToken: string }> | null {
  if (!agentSessionLeaseAdmitsWriter(record.lease)) {
    return null
  }
  const spawnToken = record.lease.ownerProcess?.spawnToken
  if (!spawnToken || !verifyAgentSessionCallerToken(sessionId, spawnToken, presentedToken)) {
    return null
  }
  return Object.freeze({ fence: record.lease.runtimeFence, spawnToken })
}
