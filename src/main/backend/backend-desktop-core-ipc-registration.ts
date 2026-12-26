import { BACKEND_DESKTOP_CORE_CHANNEL } from '../../shared/backend/backend-control-lane'
import {
  BackendDesktopCoreCallSchema,
  GetSshTargetResultSchema,
  type ApproveUncHostResult,
  type AuthorizeLocalPathResult,
  type GetAllowedRootsResult,
  type GetSshTargetResult,
  type StoreLocalChatAttachmentResult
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

  registrar.handle(
    BACKEND_DESKTOP_CORE_CHANNEL,
    async (
      _event,
      raw: unknown
    ): Promise<
      | AuthorizeLocalPathResult
      | StoreLocalChatAttachmentResult
      | GetAllowedRootsResult
      | GetSshTargetResult
      | ApproveUncHostResult
    > => {
      if (disposed) {
        throw new Error('Backend desktop core calls are disposed.')
      }
      const req = BackendDesktopCoreCallSchema.parse(raw)
      if (req.call === 'authorizeLocalPath') {
        const { resolveDesktopAuthorizedPath } =
          await import('../filesystem/access/local-file-access-resolution')
        return resolveDesktopAuthorizedPath(req.args.path, store)
      }
      if (req.call === 'getAllowedRoots') {
        const { getAllowedRoots } = await import('../filesystem/access/filesystem-allowed-roots')
        const roots = [...(await getAllowedRoots(store))]
        if (disposed) {
          throw new Error('Backend desktop core calls are disposed.')
        }
        return {
          roots,
          allowedUncHosts: [...(store.getSettings().allowedUncHosts ?? [])]
        }
      }
      if (req.call === 'getSshTarget') {
        const target = store.getSshTarget(req.args.connectionId)
        return target ? GetSshTargetResultSchema.parse(target) : null
      }
      if (req.call === 'approveUncHost') {
        const [{ normalizeUncHostKey }, { approveUncHostForSession }] = await Promise.all([
          import('../../shared/file-access/unc-host'),
          import('../filesystem/access/unc-host-approval')
        ])
        if (disposed) {
          throw new Error('Backend desktop core calls are disposed.')
        }
        const hostKey = normalizeUncHostKey(req.args.host)
        if (!hostKey) {
          return { approved: false }
        }
        approveUncHostForSession(hostKey)
        if (req.args.persist) {
          const existing = store.getSettings().allowedUncHosts ?? []
          if (!existing.some((entry) => normalizeUncHostKey(entry) === hostKey)) {
            store.updateSettings(
              { allowedUncHosts: [...existing, hostKey] },
              { notifyListeners: true }
            )
          }
        }
        return { approved: true }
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
