import { describe, expect, it } from 'vitest'
import {
  INITIAL_FORK_DIALOG_STATE,
  LARGE_FORK_HISTORY_BYTES,
  beginForkCancel,
  finishForkDialog,
  formatForkHistorySize,
  isLargeForkHistory,
  openForkConfirmation,
  resolveForkSourceSize,
  startForkCopy
} from './native-chat-fork-dialog-state'

describe('native-chat fork confirmation state transitions', () => {
  it('transitions idle -> confirming -> size known -> copying -> cancelling -> idle', () => {
    const confirming = openForkConfirmation(INITIAL_FORK_DIALOG_STATE, 'item-1')
    expect(confirming).toEqual({
      phase: 'confirming',
      itemId: 'item-1',
      sizeStatus: 'loading',
      byteSize: null
    })

    const withSize = resolveForkSourceSize(confirming, 'item-1', 4 * 1024 ** 3)
    expect(withSize).toEqual({
      phase: 'confirming',
      itemId: 'item-1',
      sizeStatus: 'known',
      byteSize: 4 * 1024 ** 3
    })

    const copying = startForkCopy(withSize)
    expect(copying).toEqual({
      phase: 'copying',
      itemId: 'item-1',
      byteSize: 4 * 1024 ** 3,
      cancelling: false
    })

    const cancelling = beginForkCancel(copying)
    expect(cancelling).toEqual({
      phase: 'copying',
      itemId: 'item-1',
      byteSize: 4 * 1024 ** 3,
      cancelling: true
    })

    expect(finishForkDialog()).toEqual({ phase: 'idle' })
  })

  it('ignores duplicate opens while active and ignores stale size replies for another item', () => {
    const confirming = openForkConfirmation(INITIAL_FORK_DIALOG_STATE, 'item-1')
    expect(openForkConfirmation(confirming, 'item-2')).toBe(confirming)
    expect(resolveForkSourceSize(confirming, 'item-2', 2048)).toBe(confirming)

    const unavailable = resolveForkSourceSize(confirming, 'item-1', null)
    expect(unavailable).toEqual({
      phase: 'confirming',
      itemId: 'item-1',
      sizeStatus: 'unavailable',
      byteSize: null
    })

    const copying = startForkCopy(unavailable)
    expect(openForkConfirmation(copying, 'item-3')).toBe(copying)
    expect(startForkCopy(copying)).toBe(copying)
    expect(beginForkCancel(INITIAL_FORK_DIALOG_STATE)).toBe(INITIAL_FORK_DIALOG_STATE)
  })

  it('formats transcript sizes and detects large histories at the threshold', () => {
    expect(formatForkHistorySize(null)).toBeNull()
    expect(formatForkHistorySize(0)).toBeNull()
    expect(formatForkHistorySize(-10)).toBeNull()
    expect(formatForkHistorySize(Number.NaN)).toBeNull()
    expect(formatForkHistorySize(512)).toBe('512 B')
    expect(formatForkHistorySize(1536)).toBe('1.5 KB')
    expect(formatForkHistorySize(120 * 1024 * 1024)).toBe('120.0 MB')
    expect(formatForkHistorySize(4 * 1024 ** 3)).toBe('4.0 GB')

    expect(isLargeForkHistory(null)).toBe(false)
    expect(isLargeForkHistory(LARGE_FORK_HISTORY_BYTES - 1)).toBe(false)
    expect(isLargeForkHistory(LARGE_FORK_HISTORY_BYTES)).toBe(true)
  })
})
