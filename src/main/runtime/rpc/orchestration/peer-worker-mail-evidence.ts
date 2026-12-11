const FIELD = '__orcaWorkerMailDispatch'
const RECIPIENTS = '__orcaWorkerMailRecipients'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function peerWorkerMailEvidence(dispatchId: string | undefined): object {
  return dispatchId ? { [FIELD]: dispatchId } : {}
}

export function readPeerWorkerMailEvidence(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const dispatchId = value[FIELD]
  return typeof dispatchId === 'string' && dispatchId ? dispatchId : undefined
}

export function workerMailRecipientEvidence(recipients: Record<string, string | null>): object {
  return Object.keys(recipients).length ? { [RECIPIENTS]: recipients } : {}
}

export function readWorkerMailRecipient(value: unknown, messageId: string): string | undefined {
  if (!isRecord(value) || !isRecord(value[RECIPIENTS])) {
    return undefined
  }
  const dispatchId = value[RECIPIENTS][messageId]
  return typeof dispatchId === 'string' && dispatchId ? dispatchId : undefined
}

export function stripPeerWorkerMailEvidence(value: unknown): unknown {
  if (!isRecord(value) || (!(FIELD in value) && !(RECIPIENTS in value))) {
    return value
  }
  const { [FIELD]: _evidence, [RECIPIENTS]: _recipients, ...publicResult } = value
  return publicResult
}
