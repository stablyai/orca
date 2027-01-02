import { randomUUID } from 'node:crypto'
import { ipcMain, type BrowserWindow } from 'electron'
import { DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { BrowserError } from '../browser-error'

const SCOPE_REPLY_TIMEOUT_MS = 5_000

const stoppedScopeError = () =>
  new BrowserError(
    DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
    'The Orca desktop stopped sharing its browser before this command ran.'
  )

const noWindowScopeError = () =>
  new BrowserError(
    DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
    'The Orca desktop has no open window to check which workspaces this host may use. Open Orca on the desktop and try again.'
  )

// The renderer owns host/workspace mappings and unmounted page records; null denies access, and
// no answer rejects so the host hears "try again" instead of a scope refusal.
export function rendererResolveRemoteCliWorkspace(
  getWindow: () => BrowserWindow | null,
  query: { environmentId: string; workspaceId?: string; pageId?: string },
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) {
    return Promise.reject(stoppedScopeError())
  }
  const win = getWindow()
  if (!win || win.isDestroyed()) {
    return Promise.reject(noWindowScopeError())
  }
  const rendererWebContents = win.webContents
  const requestId = randomUUID()
  return new Promise<string | null>((resolve, reject) => {
    const onAbort = (): void => finish({ error: stoppedScopeError() })
    const onDestroyed = (): void => finish({ error: noWindowScopeError() })
    const finish = (outcome: { workspaceId: string | null } | { error: BrowserError }): void => {
      clearTimeout(timer)
      ipcMain.removeListener('browser:remoteCliScopeReply', handler)
      if (signal) {
        signal.removeEventListener('abort', onAbort)
        rendererWebContents.removeListener('destroyed', onDestroyed)
      }
      if ('error' in outcome) {
        reject(outcome.error)
      } else {
        resolve(outcome.workspaceId)
      }
    }
    const handler = (event: Electron.IpcMainEvent, reply: unknown): void => {
      if (
        event.sender !== rendererWebContents ||
        !reply ||
        typeof reply !== 'object' ||
        !('requestId' in reply) ||
        reply.requestId !== requestId
      ) {
        return
      }
      finish({
        workspaceId:
          'workspaceId' in reply && typeof reply.workspaceId === 'string' && reply.workspaceId
            ? reply.workspaceId
            : null
      })
    }
    const timer = setTimeout(
      () =>
        finish({
          error: new BrowserError(
            'browser_timeout',
            `The Orca desktop window did not answer within ${SCOPE_REPLY_TIMEOUT_MS / 1000} seconds, so nothing ran. Try again.`
          )
        }),
      SCOPE_REPLY_TIMEOUT_MS
    )
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
      rendererWebContents.once('destroyed', onDestroyed)
    }
    ipcMain.on('browser:remoteCliScopeReply', handler)
    rendererWebContents.send('browser:requestRemoteCliScope', { requestId, ...query })
  })
}
