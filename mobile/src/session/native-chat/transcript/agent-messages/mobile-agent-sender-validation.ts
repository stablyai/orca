import type {
  AgentSenderAssociation,
  AgentSenderPublication,
  AgentSenderRevision
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-associations'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function everyElement<T>(
  value: unknown,
  guard: (item: unknown) => item is T
): value is readonly T[] {
  if (!Array.isArray(value)) {
    return false
  }
  for (let i = 0; i < value.length; i++) {
    if (!guard(value[i])) {
      return false
    }
  }
  return true
}

function isAgentSenderAssociation(value: unknown): value is AgentSenderAssociation {
  return (
    isRecord(value) &&
    typeof value.identity === 'string' &&
    typeof value.paneKey === 'string' &&
    typeof value.worktreeId === 'string' &&
    (value.sessionId === undefined || typeof value.sessionId === 'string') &&
    (value.dispatchActor === undefined || value.dispatchActor === true)
  )
}

function isAgentSenderPrincipal(
  value: unknown
): value is AgentSenderPublication['principals'][number] {
  return (
    isRecord(value) &&
    typeof value.peerFingerprint === 'string' &&
    typeof value.homePeerFingerprint === 'string'
  )
}

function isAgentSenderAttachment(
  value: unknown
): value is AgentSenderPublication['attachments'][number] {
  return (
    isRecord(value) &&
    typeof value.homePeerFingerprint === 'string' &&
    isAgentSenderAssociation(value)
  )
}

export function isSafeSenderScope(value: unknown): value is string {
  return typeof value === 'string' && !(value in Object.prototype)
}

export function isAgentSenderRevision(value: unknown): value is AgentSenderRevision {
  return (
    isRecord(value) &&
    typeof value.epoch === 'string' &&
    typeof value.revision === 'number' &&
    Number.isFinite(value.revision)
  )
}

export function isAgentSenderPublication(value: unknown): value is AgentSenderPublication {
  if (!isRecord(value)) {
    return false
  }
  return (
    (value.peerFingerprint === undefined || typeof value.peerFingerprint === 'string') &&
    everyElement(value.associations, isAgentSenderAssociation) &&
    everyElement(value.principals, isAgentSenderPrincipal) &&
    everyElement(value.attachments, isAgentSenderAttachment) &&
    isAgentSenderRevision(value.revision)
  )
}
