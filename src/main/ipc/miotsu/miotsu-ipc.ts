import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { getMiotsuConnectionService } from '../../miotsu/credentials/miotsu-service'
import type {
  MiotsuConnectArgs,
  MiotsuCredentialError,
  MiotsuSelectionArgs,
  MiotsuStatusArgs
} from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuConnectionService } from '../../miotsu/credentials/miotsu-connection-service'

export { MIOTSU_IPC_CHANNELS } from './miotsu-ipc-channels'

/**
 * Renderer-facing Miotsu surface. A token may arrive once on connect; every response is status
 * and metadata only, never the token. REQ-039 and REQ-053.
 */
export function registerMiotsuHandlers(
  ipc: IpcHandleRegistrar = ipcMain,
  service: MiotsuConnectionService = getMiotsuConnectionService()
): void {
  ipc.handle('miotsu:connect', async (_event, args: unknown) => {
    const input = connectArgs(args)
    return input.ok ? service.connect(input.args) : input
  })

  ipc.handle('miotsu:status', async (_event, args?: unknown) => {
    return service.status(statusArgs(args))
  })

  ipc.handle('miotsu:disconnect', async (_event, args?: unknown) => {
    return service.disconnect(selectionArgs(args))
  })

  ipc.handle('miotsu:verify', async (_event, args?: unknown) => {
    return service.verify(selectionArgs(args))
  })
}

function connectArgs(
  value: unknown
): { ok: true; args: MiotsuConnectArgs } | { ok: false; error: MiotsuCredentialError } {
  if (!isRecord(value) || typeof value.baseUrl !== 'string' || typeof value.token !== 'string') {
    return {
      ok: false,
      error: { code: 'invalid_request', message: 'A Miotsu URL and token are required.' }
    }
  }
  return {
    ok: true,
    args: {
      baseUrl: value.baseUrl,
      token: value.token,
      ...(typeof value.account === 'string' ? { account: value.account } : {}),
      ...(typeof value.expiresAt === 'string' ? { expiresAt: value.expiresAt } : {}),
      ...(typeof value.allowLoopbackHttp === 'boolean'
        ? { allowLoopbackHttp: value.allowLoopbackHttp }
        : {}),
      ...(typeof value.confirmApiOrigin === 'boolean'
        ? { confirmApiOrigin: value.confirmApiOrigin }
        : {}),
      ...(typeof value.confirmAuthentication === 'boolean'
        ? { confirmAuthentication: value.confirmAuthentication }
        : {})
    }
  }
}

function statusArgs(value: unknown): MiotsuStatusArgs {
  return isRecord(value) && typeof value.account === 'string' ? { account: value.account } : {}
}

function selectionArgs(value: unknown): MiotsuSelectionArgs {
  if (!isRecord(value)) {
    return {}
  }
  return {
    ...(typeof value.installationId === 'string' ? { installationId: value.installationId } : {}),
    ...(typeof value.apiOrigin === 'string' ? { apiOrigin: value.apiOrigin } : {}),
    ...(typeof value.account === 'string' ? { account: value.account } : {})
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
