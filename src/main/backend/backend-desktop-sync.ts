import { BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL } from '#shared/backend/backend-control-lane'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import {
  createRendererShutdownCheckpointService,
  type RendererShutdownCapture,
  type ShutdownCheckpointResult
} from '../core-desktop/renderer-shutdown-checkpoint-service'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { windowSettings } from '../ipc/settings/shared-settings-handlers'
import type { WindowWriteAttribution } from '../observability/window-write-attribution'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Syncs backend GlobalSettings snapshots to main and handles main-only shutdown checkpoint invokes. */
export function installBackendDesktopSync(
  deps: {
    readonly store: Store
    readonly runtime: OrcaRuntimeService
    readonly registrar: AgentHookIpcRegistrar
  },
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
): () => void {
  const { store, runtime, registrar } = deps
  const pushSettings = (initialSnapshot = false): void => {
    const effective = windowSettings(store.getSettings())
    const ui = initialSnapshot ? store.getUI() : undefined
    void notifyHost({
      op: 'settingsSnapshot',
      settings: { ...effective },
      updateUi: ui && {
        releaseChannelOverride: ui.releaseChannelOverride,
        lastUpdateCheckAt: ui.lastUpdateCheckAt,
        pendingUpdateNudgeId: ui.pendingUpdateNudgeId,
        dismissedUpdateNudgeId: ui.dismissedUpdateNudgeId
      }
    })
  }
  pushSettings(true)
  // Saved proxy settings sync starts at store load in backend-runtime-host so early traffic waits on it.
  const unsubscribeSettings = store.onSettingsChanged?.(() => {
    pushSettings()
  })
  const { windowOwnership } = runtime.parts.window
  const checkpoints = createRendererShutdownCheckpointService(
    store,
    (session) => runtime.parts.resume.quitResumeRecordsFor(session),
    (session, partition) => runtime.parts.resume.shutdownReconnectFactsFor(session, partition),
    {
      ownerOf: (workspace) => windowOwnership.ownerOf(workspace),
      shareOf: (windowKey, workspace) => windowOwnership.shareOf(windowKey, workspace),
      updateWindowView: (key, update) => windowOwnership.updateWindowView(key, update),
      hasSecondaryClaims: () => windowOwnership.hasSecondaryClaims(),
      runtimeRehydration: windowOwnership.runtimeRehydration
    }
  )
  registrar.handle(
    BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
    async (
      _event,
      capture: RendererShutdownCapture,
      senderWindowKey?: string,
      writer?: WindowWriteAttribution
    ): Promise<ShutdownCheckpointResult> => {
      const res = checkpoints.stage(capture, senderWindowKey, writer)
      return res.staged.ok ? res.durable : { ok: false }
    }
  )
  return () => {
    unsubscribeSettings?.()
    registrar.removeHandler?.(BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL)
  }
}
