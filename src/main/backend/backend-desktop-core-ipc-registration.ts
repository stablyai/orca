import { recordAgentSessionRuntimeEndAsync } from '../runtime/agent-session/records/agent-session-runtime-end-record'
import { stopQuitService } from '../startup/quit/quit-service-stop'
import { chatMoveInstallHeld } from '../updater/lifecycle/chat-move-install-hold'
import { registerBackendDesktopGroups } from './backend-desktop-groups-ipc-registration'
import { toggleAppearanceSetting } from '../persistence/applying-settings/toggle-appearance-setting'
import { BACKEND_DESKTOP_CORE_CHANNEL } from '#shared/backend/backend-control-lane'
import { watchSavedBrowserTabs } from './backend-saved-browser-tabs'
import type { SavedBrowserTabs } from '#shared/backend/backend-saved-browser-tabs'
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
import type { BotDeepLinkOutcome } from '#shared/bot-deep-link'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { collectBackendBrowserStartupState } from './backend-browser-startup'
import type { BackendExposedCoreServices } from './core-runtime'

export type BackendDesktopCoreCallsDeps = {
  readonly registrar: IpcHandleRegistrar & { removeHandler?(channel: string): void }
  readonly notifyHost?: (snapshot: SavedBrowserTabs) => Promise<void>
  readonly store: Store
  readonly runtime: OrcaRuntimeService
  readonly services?: Pick<
    BackendExposedCoreServices,
    'codexRuntimeHome' | 'plugins' | 'terminalRestore'
  >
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
  | BotDeepLinkOutcome
  | boolean
  | Record<string, unknown>
  | null

async function readUpdateBlockers(runtime: OrcaRuntimeService): Promise<UpdateBlockers> {
  const [{ hasAutomaticInstallBlockingWork }, { hasWorkingUpdateAgents }, moves] =
    await Promise.all([
      import('../updater/lifecycle/automatic-install-blocking-work'),
      import('../updater/lifecycle/update-agent-activity'),
      import('../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves')
    ])
  return {
    runningWork: hasAutomaticInstallBlockingWork(),
    chatMove: chatMoveInstallHeld(),
    workingAgents: hasWorkingUpdateAgents(runtime.parts.host?.getAgentStatusSnapshotFn?.() ?? []),
    wslMove: moves.isAnyWslMoveRunning() ? 'move' : moves.isWslMoveUndoRunning() ? 'undo' : null
  }
}

/** Handles main-only `desktop:core` questions against the backend's Store and attachment store. */
export function registerBackendDesktopCoreCalls(deps: BackendDesktopCoreCallsDeps): () => void {
  const { registrar, store, runtime, services } = deps
  let stopWatching: ReturnType<typeof watchSavedBrowserTabs>['stop'] | undefined
  const disposeGroups = registerBackendDesktopGroups(deps)
  let disposed = false

  registrar.handle(
    BACKEND_DESKTOP_CORE_CHANNEL,
    async (_event, raw: unknown): Promise<BackendDesktopCoreResult> => {
      if (disposed) {
        throw new Error('Backend desktop core calls are disposed.')
      }
      const req = BackendDesktopCoreCallSchema.parse(raw)
      if (req.call === 'toggleAppearance') {
        toggleAppearanceSetting(store, req.args.key)
        return true
      }
      if (req.call === 'verifyLocalEditorSave') {
        const { resolveLocalFileRequestPath } =
          await import('../filesystem/access/local-file-access-resolution')
        const { localFileHasSavedBytes } =
          await import('../filesystem/local-file-io/local-disk-bytes-replace')
        const { guardWslUncPathAccess } = await import('../wsl/filesystem/wsl-unc-access-gate')
        return guardWslUncPathAccess(req.args.path, async () => {
          const access = req.args.userFile ? { kind: 'user-file' } : undefined
          const path = await resolveLocalFileRequestPath(req.args.path, access, store)
          return localFileHasSavedBytes(path, req.args.sha256)
        })
      }
      if (req.call === 'setPluginShortcuts') {
        const plugins = services?.plugins
        if (plugins) {
          plugins.keybindings = {
            getOverrides: () => req.args.overrides,
            committedFloatingWorkspaceShortcutsActive: () => req.args.floating
          }
          await plugins.pluginService?.reconcileActivationState()
        }
        return true
      }
      if (req.call === 'authorizeLocalPath') {
        const { resolveDesktopAuthorizedPath } =
          await import('../filesystem/access/local-file-access-resolution')
        return resolveDesktopAuthorizedPath(req.args.path, store)
      }
      if (req.call === 'prestageBunAotRuntime') {
        const { prestageBunAotRuntimeForUpdate } =
          await import('../bun-runtime/bun-aot-runtime-lifecycle')
        void prestageBunAotRuntimeForUpdate(req.args.version)
        return true
      }
      if (req.call === 'trustFloatingDirectory') {
        const { trustFloatingWorkspaceDirectory } =
          await import('../workspaces/paths/floating-workspace-directory')
        if (!(await trustFloatingWorkspaceDirectory(store, req.args.path))) {
          return false
        }
        await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
        return true
      }
      if (req.call === 'saveNativeUiState') {
        if (Object.keys(req.args.updates).length > 0) {
          store.updateUI(req.args.updates)
        }
        return true
      }
      if (req.call === 'getUpdateBlockers') {
        return readUpdateBlockers(runtime)
      }
      if (req.call === 'openBotDeepLink') {
        const { openBotDeepLink } = await import('../bots/links/bot-deep-link-open')
        return openBotDeepLink(store, req.args, runtime)
      }
      if (req.call === 'restoreTerminals') {
        const { restoreTerminalsForWindow } =
          await import('../startup/pty-startup/legacy-worker-renderer-recovery')
        await restoreTerminalsForWindow(runtime, req.args.step, services?.terminalRestore)
        return true
      }
      if (req.call === 'recordSystemSessionEnd') {
        await recordAgentSessionRuntimeEndAsync('quit')
        return true
      }
      if (req.call === 'flushDiagnostics') {
        const { flushCoreDiagnostics } = await import('../observability/index')
        return flushCoreDiagnostics(req.cutoffMs)
      }
      if (req.call === 'settleCloudSessions') {
        const { agentHookServer } = await import('../agent-hooks/server/agent-hook-server')
        stopQuitService('hook status persistence', () => agentHookServer.flushStatusPersistSync())
        const { settleCloudSessions } =
          await import('../orca-profiles/cloud-session/profile-cloud-session-refresh')
        await settleCloudSessions()
        return true
      }
      if (req.call === 'prepareRestart') {
        if (req.reason === 'windows-administrator') {
          const { preserveAgentAuthBeforeRestart } =
            await import('../providers/accounts/agent-auth-restart-preservation')
          await preserveAgentAuthBeforeRestart({ codexRuntimeHome: services?.codexRuntimeHome })
          await store.flushPendingOrThrowAsync({
            drainToStableGeneration: false,
            trackedOnly: true
          })
          return true
        }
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
      if (req.call === 'watchSavedBrowserTabs') {
        const missed = stopWatching?.()
        stopWatching = undefined
        if (req.watching) {
          if (!deps.notifyHost) {
            throw new Error('Saved browser tab delivery is unavailable.')
          }
          const watch = watchSavedBrowserTabs(store, deps.notifyHost, missed)
          stopWatching = watch.stop
          await watch.ready
        }
        return true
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
    stopWatching?.()
    disposeGroups()
    registrar.removeHandler?.(BACKEND_DESKTOP_CORE_CHANNEL)
  }
}
