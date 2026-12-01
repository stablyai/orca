export const WSL_HISTORY_FRAME_BYTES = 64 * 1024 * 1024
export const WSL_HISTORY_PASS_TIMEOUT_MS = 10 * 60_000
export const WSL_HISTORY_BUSY = 75

export type WslHistoryStore = { distro: string; storeHome: string }

export type WslHistoryRequest =
  | { op: 'pass'; mode: 'share' | 'unshare'; accountHome: string; storeHome: string }
  | { op: 'has-markers'; storeHome: string }
  | { op: 'import'; sourceHome: string; storeHome: string }
  | { op: 'heal-open'; storeHome: string; timeoutMs: number }
  | { op: 'heal-read'; batchId: number; threadId: string }
  | { op: 'heal-clear'; batchId?: number; names: readonly string[] }

export type WslHistoryCommand =
  | (WslHistoryRequest & { id: number })
  | { op: 'cancel'; targetId: number }
  | { op: 'close' }

export type WslHistoryResult = {
  result: string
  pending?: string[]
  pendingIncomplete?: boolean
}

export type WslHistoryResponse =
  | (WslHistoryResult & { id: number })
  | { id: number; event: 'ready' | 'preempt' }
  | { id: number; error: string; code: number | null; errorName?: string }

function isRequestId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')
}

export function isWslHistoryCommand(value: unknown): value is WslHistoryCommand {
  if (!value || typeof value !== 'object' || !('op' in value)) {
    return false
  }
  if (value.op === 'close') {
    return true
  }
  if (value.op === 'cancel') {
    return 'targetId' in value && isRequestId(value.targetId)
  }
  if (!('id' in value) || !isRequestId(value.id)) {
    return false
  }
  if (value.op === 'heal-read') {
    return (
      'batchId' in value &&
      isRequestId(value.batchId) &&
      'threadId' in value &&
      typeof value.threadId === 'string'
    )
  }
  if (value.op === 'heal-clear') {
    return (
      (!('batchId' in value) || isRequestId(value.batchId)) &&
      'names' in value &&
      isStringArray(value.names)
    )
  }
  if (!('storeHome' in value) || typeof value.storeHome !== 'string') {
    return false
  }
  switch (value.op) {
    case 'pass':
      return (
        'mode' in value &&
        (value.mode === 'share' || value.mode === 'unshare') &&
        'accountHome' in value &&
        typeof value.accountHome === 'string'
      )
    case 'has-markers':
      return true
    case 'import':
      return 'sourceHome' in value && typeof value.sourceHome === 'string'
    case 'heal-open':
      return (
        'timeoutMs' in value &&
        typeof value.timeoutMs === 'number' &&
        value.timeoutMs > 0 &&
        value.timeoutMs <= WSL_HISTORY_PASS_TIMEOUT_MS
      )
    default:
      return false
  }
}

export function isWslHistoryResponse(value: unknown): value is WslHistoryResponse {
  if (!value || typeof value !== 'object' || !('id' in value)) {
    return false
  }
  if ('event' in value) {
    return (
      (value.id === 0 || isRequestId(value.id)) &&
      (value.event === 'ready' || value.event === 'preempt')
    )
  }
  if (!isRequestId(value.id)) {
    return false
  }
  if ('error' in value) {
    return (
      typeof value.error === 'string' &&
      'code' in value &&
      (value.code === null || typeof value.code === 'number') &&
      (!('errorName' in value) || typeof value.errorName === 'string')
    )
  }
  return (
    'result' in value &&
    typeof value.result === 'string' &&
    (!('pending' in value) || isStringArray(value.pending)) &&
    (!('pendingIncomplete' in value) || typeof value.pendingIncomplete === 'boolean')
  )
}
