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
