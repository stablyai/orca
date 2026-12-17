import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  HISTORY_SWIPE_AVAILABILITY_CHANNEL,
  type HistorySwipeAvailability,
  type HistorySwipeIndicatorState
} from '../../../shared/history-swipe/history-swipe-gesture'

export type HistorySwipeUiApi = {
  /** Two-finger history swipe progress for the back/forward indicator; null hides it. */
  onHistorySwipe: (callback: (indicator: HistorySwipeIndicatorState | null) => void) => () => void
  /** Back swipe committed over an open BotItemPane identified by its pane attribute value. */
  onBotItemHistoryBack: (callback: (paneId: string) => void) => () => void
  /** Reports whether Orca app history can navigate back/forward so main avoids locking unavailable swipes. */
  setHistorySwipeAvailability: (availability: HistorySwipeAvailability) => void
}

export const historySwipeUiApi = {
  onHistorySwipe: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      indicator: HistorySwipeIndicatorState | null
    ) => callback(indicator)
    return subscribeToIpc('ui:historySwipe', listener)
  },
  onBotItemHistoryBack: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, paneId: string) => callback(paneId)
    ipcRenderer.on('ui:botItemHistoryBack', listener)
    return () => ipcRenderer.removeListener('ui:botItemHistoryBack', listener)
  },
  setHistorySwipeAvailability: (availability) => {
    ipcRenderer.send(HISTORY_SWIPE_AVAILABILITY_CHANNEL, availability)
  }
} satisfies HistorySwipeUiApi
