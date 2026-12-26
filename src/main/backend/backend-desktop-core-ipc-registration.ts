import { BACKEND_DESKTOP_CORE_CHANNEL } from '../../shared/backend/backend-control-lane'
import {
  BackendDesktopCoreCallSchema,
  type AuthorizeLocalPathResult,
  type PrepareRestartResult,
  type SaveNativeUiStateResult,
  type StoreLocalChatAttachmentResult
} from '../../shared/backend/backend-desktop-core-contract'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BackendExposedCoreServices } from './core-runtime'

export type BackendDesktopCoreCallsDeps = {
  readonly registrar: IpcHandleRegistrar & { removeHandler?(channel: string): void }
  readonly store: Store
  readonly runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>
  readonly services?: Pick<BackendExposedCoreServices, 'codexRuntimeHome'>
}

type BackendDesktopCoreResult =
  | AuthorizeLocalPathResult
  | StoreLocalChatAttachmentResult
  | SaveNativeUiStateResult
  | PersistedUIState
  | PrepareRestartResult

/** Handles main-only `desktop:core` questions against the backend's Store and attachment store. */
export function registerBackendDesktopCoreCalls(deps: BackendDesktopCoreCallsDeps): () => void {
  const { registrar, store, runtime, services } = deps
  let disposed = false
  let lastAppliedNativeUiSeq = 0

  registrar.handle(
    BACKEND_DESKTOP_CORE_CHANNEL,
    async (_event, raw: unknown): Promise<BackendDesktopCoreResult> => {
      if (disposed) {
        throw new Error('Backend desktop core calls are disposed.')
      }
      const req = BackendDesktopCoreCallSchema.parse(raw)
      if (req.call === 'authorizeLocalPath') {
        const { resolveDesktopAuthorizedPath } =
          await import('../filesystem/access/local-file-access-resolution')
        return resolveDesktopAuthorizedPath(req.args.path, store)
      }
      if (req.call === 'saveNativeUiState') {
        if (req.args.seq > lastAppliedNativeUiSeq) {
          lastAppliedNativeUiSeq = req.args.seq
          if (Object.keys(req.args.updates).length > 0) {
            store.updateUI(req.args.updates)
          }
        }
        return { seq: req.args.seq }
      }
      if (req.call === 'readNativeUiState') {
        return store.getUI()
      }
      if (req.call === 'prepareRestart') {
        const { preserveStateBeforeUpdateRestart } =
          await import('../core-desktop/update-restart-preservation')
        await preserveStateBeforeUpdateRestart({
          codexRuntimeHome: services?.codexRuntimeHome,
          store
        })
        return { ok: true }
      }
      const [
        { ensureStructuredAgentSessionHostUnlessRefused },
        { getAgentSessionAttachmentStore }
      ] = await Promise.all([
        import('../runtime/agent-session/installation/structured-agent-session-host-refusal'),
        import('../native-chat/agent-session-attachments/agent-session-attachment-store-registry')
      ])
      let attachmentStore = null
      try {
        await ensureStructuredAgentSessionHostUnlessRefused(() =>
          runtime.ensureStructuredAgentSessionHost()
        )
        attachmentStore = getAgentSessionAttachmentStore()
      } catch {
        attachmentStore = null
      }
      if (disposed) {
        throw new Error('Backend desktop core calls are disposed.')
      }
      if (!attachmentStore) {
        return null
      }
      const bytes = Buffer.from(
        req.args.bytes.buffer,
        req.args.bytes.byteOffset,
        req.args.bytes.byteLength
      )
      return attachmentStore.storeFile(req.args.name, bytes)
    }
  )

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    registrar.removeHandler?.(BACKEND_DESKTOP_CORE_CHANNEL)
  }
}
