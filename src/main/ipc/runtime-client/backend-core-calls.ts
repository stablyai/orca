import {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD
} from '../../../shared/backend/backend-control-lane'
import {
  AuthorizeLocalPathResultSchema,
  PrepareRestartResultSchema,
  SaveNativeUiStateResultSchema,
  StoreLocalChatAttachmentResultSchema,
  type AuthorizeLocalPathResult,
  type BackendDesktopCoreCall,
  type MainOwnedUiUpdates,
  type SaveNativeUiStateResult,
  type StoreLocalChatAttachmentResult
} from '../../../shared/backend/backend-desktop-core-contract'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendDesktopCoreClient = {
  authorizeLocalPath(path: string): Promise<AuthorizeLocalPathResult>
  storeLocalChatAttachment(name: string, bytes: Uint8Array): Promise<StoreLocalChatAttachmentResult>
  saveNativeUiState(seq: number, updates: MainOwnedUiUpdates): Promise<SaveNativeUiStateResult>
  readNativeUiState(): Promise<PersistedUIState>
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

    async saveNativeUiState(seq, updates) {
      const parsed = SaveNativeUiStateResultSchema.safeParse(
        await invoke({ call: 'saveNativeUiState', args: { seq, updates } })
      )
      if (!parsed.success || parsed.data.seq !== seq) {
        throw new Error('Backend did not confirm the saved window state.')
      }
      return parsed.data
    },

    async readNativeUiState() {
      const raw = await invoke({ call: 'readNativeUiState' })
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Backend returned an invalid UI state snapshot.')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend returns store.getUI() over desktop:core.
      return raw as PersistedUIState
    },

    async prepareRestart() {
      if (!PrepareRestartResultSchema.safeParse(await invoke({ call: 'prepareRestart' })).success) {
        throw new Error('Backend did not confirm restart state preservation.')
      }
    }
  }
}
