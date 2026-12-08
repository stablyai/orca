const FIELD = '__orcaWorkerMailDispatch'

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

export function stripPeerWorkerMailEvidence(value: unknown): unknown {
  if (!isRecord(value) || !(FIELD in value)) {
    return value
  }
  const { [FIELD]: _evidence, ...publicResult } = value
  return publicResult
}
