import { join } from 'node:path'
import { app, webContents, type IpcMainInvokeEvent } from 'electron'
import { createBalanceService } from '../../kimi-api/balance'
import { createKimiVault } from '../../kimi-api/vault'
import { getMainHttpClient } from '../../network/http-client'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustRendererSender } from '../renderer-requests/main-renderer-sender-trust'

function check(event: IpcMainInvokeEvent) {
  if (
    !isFullTrustRendererSender(event.sender) ||
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame
  ) {
    throw new Error('Local desktop window required')
  }
}

/** No runtime RPC handlers. Broadcast invalidations only, never amounts or credentials. */
export function registerKimiHandlers(ipc: IpcHandleRegistrar) {
  const service = createBalanceService(
    createKimiVault(join(app.getPath('userData'), 'local-credentials', 'kimi-api-balance.enc')),
    getMainHttpClient(),
    () => {
      for (const target of webContents.getAllWebContents()) {
        if (isFullTrustRendererSender(target)) {
          target.send('kimiApi:changed')
        }
      }
    }
  )
  ipc.handle('kimiApi:read', (event, mode: unknown) => {
    check(event)
    return service.read(mode === 'snapshot' || mode === 'legacy-hidden' ? mode : undefined)
  })
  ipc.handle('kimiApi:refresh', (event, manual: unknown, revision: unknown) => {
    check(event)
    if (manual === false) {
      return service.refresh(false)
    }
    if (
      (manual !== true && manual !== 'shared') ||
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision)
    ) {
      throw new Error('Invalid balance refresh')
    }
    return service.refresh(manual, revision)
  })
  ipc.handle('kimiApi:replace', (event, key: unknown, revision: unknown) => {
    check(event)
    if (key === null && typeof revision === 'number' && Number.isSafeInteger(revision)) {
      return service.replace(null, revision)
    }
    if (typeof key !== 'string') {
      throw new Error('Invalid API key')
    }
    return service.replace(key)
  })
  for (const action of ['automatic', 'visibility'] as const) {
    ipc.handle(`kimiApi:${action}`, (event, enabled: unknown, revision: unknown) => {
      check(event)
      if (
        typeof enabled !== 'boolean' ||
        typeof revision !== 'number' ||
        !Number.isSafeInteger(revision)
      ) {
        throw new Error('Invalid Kimi preference')
      }
      return service[action](enabled, revision)
    })
  }
}
