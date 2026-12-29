import { ipcMain, type IpcMainEvent } from 'electron'
import { parseExactHostId } from '#shared/window-ownership/window-claim-codec'
import {
  OWNERSHIP_TAB_SPOT_ANSWER_CHANNEL,
  OWNERSHIP_TAB_SPOT_ASKED_CHANNEL,
  type TabSpotQuestion,
  type TabWorkspaceSpot,
  type WindowDropTab
} from '#shared/window-ownership/window-ownership-contracts'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  isAppWindowRendererCrashed,
  isFullTrustWindowSender,
  type AppWindowEntry
} from '../app-window-registry'

const ANSWER_LIMIT_MS = 1_000

type Waiting = { webContentsId: number; settle: (spot: TabWorkspaceSpot | null) => void }

export function parseTabWorkspaceSpot(raw: unknown): TabWorkspaceSpot | null {
  if (!isPlainRecord(raw) || typeof raw.workspaceKey !== 'string' || !raw.workspaceKey) {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  const { workspaceKey, groupId, afterTabId, splitSide, opening } = raw
  if (!hostId) {
    return null
  }
  return {
    hostId,
    workspaceKey,
    ...(typeof groupId === 'string' ? { groupId } : {}),
    ...(typeof afterTabId === 'string' || afterTabId === null ? { afterTabId } : {}),
    ...(splitSide === 'left' || splitSide === 'right' || splitSide === 'up' || splitSide === 'down'
      ? { splitSide }
      : {}),
    ...(opening === true ? { opening } : {})
  }
}

/** Only the window under a dragged tab knows its rows and tab strips, so main asks it where the tab would land. */
export function createTabSpotQuestions(): {
  ask: (
    target: AppWindowEntry,
    point: { readonly x: number; readonly y: number },
    tab: WindowDropTab,
    dropping?: true
  ) => Promise<TabWorkspaceSpot | null>
  clear: (target: AppWindowEntry) => void
  dispose: () => void
} {
  const waiting = new Map<number, Waiting>()
  let lastSeq = 0

  const send = (target: AppWindowEntry, question: TabSpotQuestion | null): boolean => {
    if (target.window.isDestroyed() || isAppWindowRendererCrashed(target)) {
      return false
    }
    try {
      target.window.webContents.send(OWNERSHIP_TAB_SPOT_ASKED_CHANNEL, question)
      return true
    } catch {
      return false
    }
  }

  const onAnswer = (event: IpcMainEvent, seq: unknown, raw: unknown): void => {
    const entry = typeof seq === 'number' ? waiting.get(seq) : undefined
    if (entry?.webContentsId === event.sender.id && isFullTrustWindowSender(event.sender)) {
      entry.settle(parseTabWorkspaceSpot(raw))
    }
  }
  ipcMain.on(OWNERSHIP_TAB_SPOT_ANSWER_CHANNEL, onAnswer)

  return {
    ask: (target, point, tab, dropping) => {
      if (target.window.isDestroyed()) {
        return Promise.resolve(null)
      }
      const seq = ++lastSeq
      const content = target.window.getContentBounds()
      const zoom = target.window.webContents.getZoomFactor() || 1
      const { promise, resolve } = Promise.withResolvers<TabWorkspaceSpot | null>()
      const timer = setTimeout(() => settle(null), ANSWER_LIMIT_MS)
      timer.unref?.()
      const settle = (spot: TabWorkspaceSpot | null): void => {
        clearTimeout(timer)
        waiting.delete(seq)
        resolve(spot)
      }
      waiting.set(seq, { webContentsId: target.webContentsId, settle })
      const asked = send(target, {
        seq,
        x: (point.x - content.x) / zoom,
        y: (point.y - content.y) / zoom,
        from: { hostId: tab.hostId, workspaceKey: tab.workspaceKey },
        ...(dropping ? { dropping } : {})
      })
      if (!asked) {
        settle(null)
      }
      return promise
    },
    clear: (target) => void send(target, null),
    dispose: () => {
      ipcMain.removeListener(OWNERSHIP_TAB_SPOT_ANSWER_CHANNEL, onAnswer)
      for (const { settle } of waiting.values()) {
        settle(null)
      }
    }
  }
}
