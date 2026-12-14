import { ipcRenderer } from 'electron'
import {
  HISTORY_SWIPE_AVAILABILITY_CHANNEL,
  type HistorySwipeAvailability,
  type HistorySwipeIndicatorState
} from '../../../shared/history-swipe/history-swipe-gesture'

export type HistorySwipeUiApi = {
  /** Two-finger history swipe progress for the back/forward indicator; null hides it. */
  onHistorySwipe: (callback: (indicator: HistorySwipeIndicatorState | null) => void) => () => void
  /** Reports whether Orca app history can navigate back/forward so main avoids locking unavailable swipes. */
  setHistorySwipeAvailability: (availability: HistorySwipeAvailability) => void
}

export const historySwipeUiApi = {
  onHistorySwipe: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      indicator: HistorySwipeIndicatorState | null
    ) => callback(indicator)
    ipcRenderer.on('ui:historySwipe', listener)
    return () => ipcRenderer.removeListener('ui:historySwipe', listener)
  },
  setHistorySwipeAvailability: (availability) => {
    ipcRenderer.send(HISTORY_SWIPE_AVAILABILITY_CHANNEL, availability)
  }
} satisfies HistorySwipeUiApi
