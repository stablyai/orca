import { expect, it } from 'vitest'
import { sessionContentVisibility } from './session-connection-verdict'

// #94273 blank frame: loading and empty followed the raw link, offline followed the calmed state,
// and a brief drop cleared all three.
it('keeps loading and empty views up while a brief drop still presents connected', () => {
  const briefDrop = {
    connState: 'reconnecting' as const,
    presentedConnState: 'connected' as const,
    visibleTabCount: 0,
    activeHandle: null,
    nothingActive: true
  }

  expect(sessionContentVisibility({ ...briefDrop, terminalsLoaded: false })).toEqual({
    showLoadingState: true,
    showEmptyState: false,
    showOfflineState: false
  })
  expect(sessionContentVisibility({ ...briefDrop, terminalsLoaded: true })).toEqual({
    showLoadingState: false,
    showEmptyState: true,
    showOfflineState: false
  })
  expect(
    sessionContentVisibility({
      connState: 'reconnecting',
      presentedConnState: 'reconnecting',
      terminalsLoaded: false,
      visibleTabCount: 0,
      activeHandle: null,
      nothingActive: true
    })
  ).toEqual({ showLoadingState: false, showEmptyState: false, showOfflineState: true })
})
