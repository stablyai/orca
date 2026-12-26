import {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD
} from '../../../shared/backend/backend-control-lane'
import {
  AuthorizeLocalPathResultSchema,
  StoreLocalChatAttachmentResultSchema,
  type AuthorizeLocalPathResult,
  type BackendDesktopCoreCall,
  type MainOwnedUiUpdates,
  type StoreLocalChatAttachmentResult
} from '../../../shared/backend/backend-desktop-core-contract'
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendDesktopCoreClient = {
  authorizeLocalPath(path: string): Promise<AuthorizeLocalPathResult>
  storeLocalChatAttachment(name: string, bytes: Uint8Array): Promise<StoreLocalChatAttachmentResult>
  saveNativeUiState(updates: MainOwnedUiUpdates): Promise<void>
  prepareRestart(): Promise<void>
}

/** Main-side client for main-only `desktop:core` calls; a lost or invalid backend reply fails closed. */
export function createBackendDesktopCoreCalls(
  backend: BackendRuntimeControlClient | null | undefined
): BackendDesktopCoreClient {
  const invoke = async (call: BackendDesktopCoreCall): Promise<unknown> => {
    if (!backend) {
      throw new Error(backendRoleMessages('runtime').disconnected)
    }
    return backend.callRuntimeControl(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD, {
      channel: BACKEND_DESKTOP_CORE_CHANNEL,
      senderId: 0,
      args: [call]
    })
  }

  return {
    async authorizeLocalPath(path) {
      const raw = await invoke({ call: 'authorizeLocalPath', args: { path } })
      const parsed = AuthorizeLocalPathResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('Access denied: backend did not authorize the path.')
      }
      return parsed.data
    },

    async storeLocalChatAttachment(name, bytes) {
      const raw = await invoke({ call: 'storeLocalChatAttachment', args: { name, bytes } })
      const parsed = StoreLocalChatAttachmentResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('The chat attachment store returned an invalid path.')
      }
      return parsed.data
    },

    async saveNativeUiState(updates) {
      if ((await invoke({ call: 'saveNativeUiState', args: { updates } })) !== true) {
        throw new Error('Backend did not confirm the saved window state.')
      }
    },

    async prepareRestart() {
      if ((await invoke({ call: 'prepareRestart' })) !== true) {
        throw new Error('Backend did not confirm restart state preservation.')
      }
    }
  }
}
