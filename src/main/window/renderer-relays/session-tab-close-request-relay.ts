import type { BrowserWindow } from 'electron'
import type {
  SessionTabCloseRequest,
  SessionTabCloseResponse
} from '../../../shared/workspace-layout/client-views/session-tab-close'
import { SESSION_TAB_CLOSE_TIMEOUT_ERROR } from '../../../shared/workspace-layout/client-views/session-tab-close'
import { requestRendererReply } from './renderer-reply-request'

const SESSION_TAB_CLOSE_CONFIRMATION_MS = 5 * 60_000
const SESSION_TAB_CLOSE_RESPONSE_GRACE_MS = 5_000

export async function requestSessionTabCloseFromRenderer(
  mainWindow: BrowserWindow,
  tabId: string,
  worktreeId: string,
  options: { force?: boolean } = {}
): Promise<void> {
  const response = await requestRendererReply<SessionTabCloseResponse>(mainWindow, {
    requestChannel: 'ui:sessionTabCloseRequest',
    replyChannel: 'ui:sessionTabCloseResponse',
    payload: {
      tabId,
      worktreeId,
      expiresAt: Date.now() + SESSION_TAB_CLOSE_CONFIRMATION_MS,
      ...(options.force ? { force: true } : {})
    } satisfies Omit<SessionTabCloseRequest, 'requestId'>,
    timeoutMs: SESSION_TAB_CLOSE_CONFIRMATION_MS + SESSION_TAB_CLOSE_RESPONSE_GRACE_MS,
    timeoutError: SESSION_TAB_CLOSE_TIMEOUT_ERROR
  })
  if (response.error) {
    throw new Error(response.error)
  }
}
