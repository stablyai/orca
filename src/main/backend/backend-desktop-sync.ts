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
  const initial = store.getSettings()
  // Main's Chromium session runs relayed integration HTTP but starts from default settings in this mode.
  void notifyHost({
    op: 'proxySettings',
    httpProxyUrl: initial.httpProxyUrl,
    httpProxyBypassRules: initial.httpProxyBypassRules
  })
  pushSettings(true)
  const unsubscribeSettings = store.onSettingsChanged?.((updates, next) => {
    if ('httpProxyUrl' in updates || 'httpProxyBypassRules' in updates) {
      void notifyHost({
        op: 'proxySettings',
        httpProxyUrl: next.httpProxyUrl,
        httpProxyBypassRules: next.httpProxyBypassRules
      })
    }
    pushSettings()
  })
  const checkpoints = createRendererShutdownCheckpointService(
    store,
    (session) => runtime.parts.resume.quitResumeRecordsFor(session),
    (session, partition) => runtime.parts.resume.shutdownReconnectFactsFor(session, partition),
    {
      ownerOf: (workspace) => runtime.windowOwnership.ownerOf(workspace),
      shareOf: (windowKey, workspace) => runtime.windowOwnership.shareOf(windowKey, workspace),
      updateWindowView: (key, update) => runtime.windowOwnership.updateWindowView(key, update),
      hasSecondaryClaims: () => runtime.windowOwnership.hasSecondaryClaims(),
      runtimeRehydration: runtime.windowOwnership.runtimeRehydration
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
