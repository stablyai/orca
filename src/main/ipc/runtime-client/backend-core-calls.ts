import { BACKEND_RUNTIME_CONTROL_INVOKE_METHOD } from '../../../shared/backend/backend-control-lane'
import {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BackendDesktopCoreStringResultSchema,
  type BackendDesktopCoreCall
} from '../../../shared/backend/backend-desktop-core-contract'
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendDesktopCoreClient = {
  authorizeLocalPath(path: string, signal?: AbortSignal): Promise<string>
  storeLocalChatAttachment(name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<string>
}

/** Main-side client for main-only `desktop:core` calls; a lost or invalid backend reply fails closed. */
export function createBackendDesktopCoreCalls(
  backend: BackendRuntimeControlClient | null | undefined
): BackendDesktopCoreClient {
  const invoke = async (call: BackendDesktopCoreCall, signal?: AbortSignal): Promise<unknown> => {
    if (!backend) {
      throw new Error(backendRoleMessages('runtime').disconnected)
    }
    return backend.callRuntimeControl(
      BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
      {
        channel: BACKEND_DESKTOP_CORE_CHANNEL,
        senderId: 0,
        args: [call]
      },
      signal
    )
  }

  return {
    async authorizeLocalPath(path, signal) {
      const raw = await invoke({ call: 'authorizeLocalPath', args: { path } }, signal)
      const parsed = BackendDesktopCoreStringResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('Access denied: backend did not authorize the path.')
      }
      return parsed.data
    },

    async storeLocalChatAttachment(name, bytes, signal) {
      const raw = await invoke({ call: 'storeLocalChatAttachment', args: { name, bytes } }, signal)
      const parsed = BackendDesktopCoreStringResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('The chat attachment store returned an invalid path.')
      }
      return parsed.data
    }
  }
}
