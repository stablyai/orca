import {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BackendDesktopCoreCallSchema
} from '../../shared/backend/backend-desktop-core-contract'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type BackendDesktopCoreCallsDeps = {
  readonly registrar: IpcHandleRegistrar & { removeHandler?(channel: string): void }
  readonly store: Store
  readonly runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>
}

/** Handles main-only `desktop:core` questions against the backend's Store and attachment store. */
export function registerBackendDesktopCoreCalls(deps: BackendDesktopCoreCallsDeps): () => void {
  const { registrar, store, runtime } = deps
  let disposed = false

  registrar.handle(BACKEND_DESKTOP_CORE_CHANNEL, async (_event, raw: unknown) => {
    if (disposed) {
      throw new Error('Backend desktop core calls are disposed.')
    }
    const req = BackendDesktopCoreCallSchema.parse(raw)
    if (req.call === 'authorizeLocalPath') {
      const { resolveDesktopAuthorizedPath } =
        await import('../ipc/filesystem/access/local-file-access-resolution')
      return resolveDesktopAuthorizedPath(req.args.path, store)
    }
    const [{ ensureStructuredAgentSessionHostUnlessRefused }, { getAgentSessionAttachmentStore }] =
      await Promise.all([
        import('../runtime/agent-session/installation/structured-agent-session-host-refusal'),
        import('../native-chat/agent-session-attachments/agent-session-attachment-store-registry')
      ])
    await ensureStructuredAgentSessionHostUnlessRefused(() =>
      runtime.ensureStructuredAgentSessionHost()
    )
    if (disposed) {
      throw new Error('Backend desktop core calls are disposed.')
    }
    const attachmentStore = getAgentSessionAttachmentStore()
    if (!attachmentStore) {
      throw new Error('The chat attachment store is not ready.')
    }
    const bytes = Buffer.from(
      req.args.bytes.buffer,
      req.args.bytes.byteOffset,
      req.args.bytes.byteLength
    )
    return attachmentStore.storeFile(req.args.name, bytes)
  })

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    registrar.removeHandler?.(BACKEND_DESKTOP_CORE_CHANNEL)
  }
}
