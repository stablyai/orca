import { formatBytesOneDecimal } from '#shared/text/format-bytes'

/** Sessions at or above 50 MiB show an explicit warning about copy duration before branching. */
export const LARGE_FORK_HISTORY_BYTES = 50 * 1024 * 1024

export type NativeChatForkDialogState =
  | { phase: 'idle' }
  | {
      phase: 'confirming'
      itemId: string
      sizeStatus: 'loading' | 'known' | 'unavailable'
      byteSize: number | null
    }
  | {
      phase: 'copying'
      itemId: string
      byteSize: number | null
      cancelling: boolean
    }

export const INITIAL_FORK_DIALOG_STATE: NativeChatForkDialogState = { phase: 'idle' }

export function openForkConfirmation(
  state: NativeChatForkDialogState,
  itemId: string
): NativeChatForkDialogState {
  if (state.phase !== 'idle') {
    return state
  }
  return { phase: 'confirming', itemId, sizeStatus: 'loading', byteSize: null }
}

export function resolveForkSourceSize(
  state: NativeChatForkDialogState,
  itemId: string,
  byteSize: number | null
): NativeChatForkDialogState {
  if (state.phase !== 'confirming' || state.itemId !== itemId) {
    return state
  }
  const validSize = byteSize !== null && Number.isFinite(byteSize) && byteSize > 0 ? byteSize : null
  return {
    ...state,
    sizeStatus: validSize !== null ? 'known' : 'unavailable',
    byteSize: validSize
  }
}

export function startForkCopy(state: NativeChatForkDialogState): NativeChatForkDialogState {
  if (state.phase !== 'confirming') {
    return state
  }
  return {
    phase: 'copying',
    itemId: state.itemId,
    byteSize: state.byteSize,
    cancelling: false
  }
}

export function beginForkCancel(state: NativeChatForkDialogState): NativeChatForkDialogState {
  if (state.phase !== 'copying' || state.cancelling) {
    return state
  }
  return { ...state, cancelling: true }
}

export function finishForkDialog(): NativeChatForkDialogState {
  return INITIAL_FORK_DIALOG_STATE
}

export function isLargeForkHistory(byteSize: number | null): boolean {
  return byteSize !== null && Number.isFinite(byteSize) && byteSize >= LARGE_FORK_HISTORY_BYTES
}

export function formatForkHistorySize(byteSize: number | null): string | null {
  if (byteSize === null || !Number.isFinite(byteSize) || byteSize <= 0) {
    return null
  }
  return formatBytesOneDecimal(byteSize)
}
