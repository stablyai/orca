import type { BrowserWindow } from 'electron'

import type {
  TerminalPaneTitleReply,
  TerminalPaneTitleRequest,
  TerminalRenameReply,
  TerminalRenameRequest,
  TerminalWindowRenameResult
} from '../../../shared/workspace-layout/terminal-surfaces/terminal-window-rename'
import { requestRendererReply } from './renderer-reply-request'

// Under the client's 15s RPC timeout so callers hear renderer_unavailable rather than hanging.
const TERMINAL_RENAME_TIMEOUT_MS = 10_000

/** Asks the window to rename a terminal tab and waits for its stored title; rejects with
 *  `renderer_unavailable` if the window closes, reloads, or times out. */
export async function requestTerminalRenameFromRenderer(
  mainWindow: BrowserWindow,
  tabId: string,
  title: string | null,
  options?: { recordInteraction: false }
): Promise<TerminalWindowRenameResult> {
  const reply = await requestRendererReply<TerminalRenameReply>(mainWindow, {
    requestChannel: 'ui:renameTerminal',
    replyChannel: 'ui:renameTerminalReply',
    payload: {
      tabId,
      title,
      ...(options?.recordInteraction === false ? { recordInteraction: false } : {})
    } satisfies Omit<TerminalRenameRequest, 'requestId'>,
    timeoutMs: TERMINAL_RENAME_TIMEOUT_MS,
    timeoutError: 'renderer_unavailable'
  })
  if (reply.error) {
    throw new Error(reply.error)
  }
  return { applied: reply.applied === true, title: reply.title ?? null }
}

/** Asks the window to name one split pane and waits for its stored title; rejects with
 *  `renderer_unavailable` if the window closes, reloads, or times out. */
export async function requestTerminalPaneTitleFromRenderer(
  mainWindow: BrowserWindow,
  tabId: string,
  leafId: string,
  title: string | null
): Promise<TerminalWindowRenameResult> {
  const reply = await requestRendererReply<TerminalPaneTitleReply>(mainWindow, {
    requestChannel: 'ui:setPaneTitle',
    replyChannel: 'ui:setPaneTitleReply',
    payload: { tabId, leafId, title } satisfies Omit<TerminalPaneTitleRequest, 'requestId'>,
    timeoutMs: TERMINAL_RENAME_TIMEOUT_MS,
    timeoutError: 'renderer_unavailable'
  })
  if (reply.error) {
    throw new Error(reply.error)
  }
  return { applied: reply.applied === true, title: reply.title ?? null }
}

export function terminalWindowRenameNotices(mainWindow: BrowserWindow): {
  renameTerminal: (
    tabId: string,
    title: string | null,
    worktreeId: string,
    options?: { recordInteraction: false }
  ) => Promise<TerminalWindowRenameResult>
  setPaneTitle: (
    tabId: string,
    leafId: string,
    title: string | null,
    worktreeId: string
  ) => Promise<TerminalWindowRenameResult>
} {
  return {
    renameTerminal: (tabId, title, _worktreeId, options) =>
      requestTerminalRenameFromRenderer(mainWindow, tabId, title, options),
    setPaneTitle: (tabId, leafId, title) =>
      requestTerminalPaneTitleFromRenderer(mainWindow, tabId, leafId, title)
  }
}
