import { BACKEND_DESKTOP_CORE_CHANNEL } from '#shared/backend/backend-control-lane'
import {
  BackendDesktopCoreCallSchema,
  GetSshTargetResultSchema,
  type ApproveUncHostResult,
  type AuthorizeLocalPathResult,
  type BrowserStartupStateResult,
  type GetSshTargetResult,
  type ListLocalSshTargetIdsResult,
  type PermitShellNetworkPathsResult,
  type UpdateBlockers,
  type StoreLocalChatAttachmentResult
} from '#shared/backend/backend-desktop-core-contract'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import type { RuntimeHostPart } from '../runtime/construction/runtime-host-part'
import type { ChatHostRuntime } from '../runtime/session-tabs/chat/structured-chat-host-contract'
import { collectBackendBrowserStartupState } from './backend-browser-startup'
import type { BackendExposedCoreServices } from './core-runtime'

export type BackendDesktopCoreCallsDeps = {
  readonly registrar: IpcHandleRegistrar & { removeHandler?(channel: string): void }
  readonly store: Store
  readonly runtime: ChatHostRuntime & {
    parts: { host?: Pick<RuntimeHostPart, 'getAgentStatusSnapshotFn'> }
  }
  readonly services?: Pick<BackendExposedCoreServices, 'codexRuntimeHome'>
}

type BackendDesktopCoreResult =
  | AuthorizeLocalPathResult
  | StoreLocalChatAttachmentResult
  | PermitShellNetworkPathsResult
  | GetSshTargetResult
  | ApproveUncHostResult
  | ListLocalSshTargetIdsResult
  | BrowserStartupStateResult
  | UpdateBlockers
  | boolean

/** Handles main-only `desktop:core` questions against the backend's Store and attachment store. */
export function registerBackendDesktopCoreCalls(deps: BackendDesktopCoreCallsDeps): () => void {
  const { registrar, store, runtime, services } = deps
  let disposed = false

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
        if (Object.keys(req.args.updates).length > 0) {
          store.updateUI(req.args.updates)
        }
        return true
      }
      if (req.call === 'getUpdateBlockers') {
        const [{ hasAutomaticInstallBlockingWork }, { hasWorkingUpdateAgents }, moves] =
          await Promise.all([
            import('../updater/lifecycle/automatic-install-blocking-work'),
            import('../updater/lifecycle/update-agent-activity'),
            import('../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves')
          ])
        return {
          runningWork: hasAutomaticInstallBlockingWork(),
          workingAgents: hasWorkingUpdateAgents(
            runtime.parts.host?.getAgentStatusSnapshotFn?.() ?? []
          ),
          wslMove: moves.isAnyWslMoveRunning()
            ? 'move'
            : moves.isWslMoveUndoRunning()
              ? 'undo'
              : null
        }
      }
      if (req.call === 'prepareRestart') {
        const { preserveStateBeforeUpdateRestart } =
          await import('../core-desktop/update-restart-preservation')
        await preserveStateBeforeUpdateRestart({
          codexRuntimeHome: services?.codexRuntimeHome,
          store
        })
        return true
      }
      if (req.call === 'permitShellNetworkPaths') {
        const { createStoreShellCorePort, permitShellNetworkPaths } =
          await import('../ipc/shell/shell-core-port')
        const allowed = await permitShellNetworkPaths(
          req.args.paths,
          createStoreShellCorePort(store)
        )
        if (disposed) {
          throw new Error('Backend desktop core calls are disposed.')
        }
        return { allowed }
      }
      if (req.call === 'getSshTarget') {
        const target = store.getSshTarget(req.args.connectionId)
        return target ? GetSshTargetResultSchema.parse(target) : null
      }
      if (req.call === 'approveUncHost') {
        const { createStoreShellCorePort } = await import('../ipc/shell/shell-core-port')
        if (disposed) {
          throw new Error('Backend desktop core calls are disposed.')
        }
        return {
          approved: Boolean(
            await createStoreShellCorePort(store).approveUncHost(req.args.host, req.args.persist)
          )
        }
      }
      if (req.call === 'listLocalSshTargetIds') {
        return store.getSshTargets().map((target) => target.id)
      }
      if (req.call === 'getBrowserStartupState') {
        return collectBackendBrowserStartupState(store)
      }
      if (req.call === 'canStopAllSessions') {
        return (await import('../ipc/pty/ipc/pty-management')).canStopAllSessions()
      }
      if (req.call === 'confirmNoDaemonSessionsRemain') {
        return (await import('../ipc/pty/ipc/pty-management')).confirmNoDaemonSessionsRemain()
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
          runtime.parts.chatHost.ensureStructuredAgentSessionHost()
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
