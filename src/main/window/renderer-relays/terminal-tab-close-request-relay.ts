import { randomUUID } from 'node:crypto'

import type {
  TerminalTabCloseRequest,
  TerminalTabCloseResponse
} from '../../../shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import { addFanoutListener, addFanoutListeners } from '../../runtime/events/event-listener-fanout'
import {
  isFanoutEventSource,
  type RendererRelayWindow,
  type RendererReplyEvent,
  type RendererReplySource
} from './renderer-reply-source'

const TERMINAL_TAB_CLOSE_TIMEOUT_MS = 20_000

export async function requestTerminalTabCloseFromRenderer(
  mainWindow: RendererRelayWindow,
  tabId: string,
  replySource: RendererReplySource,
  options: Pick<
    TerminalTabCloseRequest,
    'localPtyTeardownOwnedExternally' | 'force' | 'autoCloseSetup'
  > = {}
): Promise<void> {
  if (mainWindow.isDestroyed()) {
    throw new Error('renderer_unavailable')
  }
  const webContents = mainWindow.webContents
  if (webContents.isDestroyed()) {
    throw new Error('renderer_unavailable')
  }
  const targetWebContentsId = webContents.id
  const requestId = randomUUID()
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const releaseListeners: (() => void)[] = []
    const onRendererUnavailable = (): void => finish(new Error('renderer_unavailable'))
    const finish = (error?: Error): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      for (const release of releaseListeners) {
        release()
      }
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    const timeout = setTimeout(
      () => finish(new Error('terminal_tab_close_timeout')),
      TERMINAL_TAB_CLOSE_TIMEOUT_MS
    )
    const onResponse = (event: RendererReplyEvent, response: TerminalTabCloseResponse): void => {
      // Visible request IDs confer no authority; only the selected window may commit/reject its lifecycle transaction.
      if (event.sender.id !== targetWebContentsId || response.requestId !== requestId) {
        return
      }
      if (response.error) {
        finish(new Error(response.error))
      } else {
        finish()
      }
    }
    releaseListeners.push(addFanoutListener(replySource, 'ui:terminalTabCloseResponse', onResponse))
    // Lean test windows may lack event methods.
    if (isFanoutEventSource(mainWindow)) {
      releaseListeners.push(addFanoutListener(mainWindow, 'closed', onRendererUnavailable))
    }
    if (isFanoutEventSource(webContents)) {
      releaseListeners.push(
        addFanoutListeners(webContents, ['destroyed', 'render-process-gone'], onRendererUnavailable)
      )
    }
    const request: TerminalTabCloseRequest = { requestId, tabId, ...options }
    try {
      webContents.send('ui:terminalTabCloseRequest', request)
    } catch {
      finish(new Error('renderer_unavailable'))
    }
  })
}
