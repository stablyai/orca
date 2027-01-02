import { clearAllListenerCaches } from '#shared/agent-hook-listener/listener-state'
import {
  createHookTransportInterferenceTracker,
  describeHookTransportInterference
} from '#shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { clearAgentToolCallInputs } from '../../tool-events/agent-tool-input-cache'
import { ClaudePermissionHookHolds } from '../claude/claude-permission-hook-hold'
import { ClaudeTypingDeviceContext } from '../claude/claude-typing-device-context'
import type { StatusIngestParts } from '../ingest/status-ingest-parts'
import type { PaneStatusParts } from '../panes/pane-status-parts'
import { RestoredStatus } from '../persistence/restored-status'
import type { StatusRowParts } from '../rows/status-row-parts'
import { HookRequestHandler } from './hook-request-handler'
import { HookServerLifecycle } from './hook-server-lifecycle'
import { HookServerRuntimeEnv } from './hook-server-runtime-env'
import { StatusHookOwner } from './status-hook-owner'
import { StatusHookSwitch } from './status-hook-switch'

export type HookServerParts = ReturnType<typeof createHookServerParts>

/** Builds the server that takes hooks over HTTP, and what loads, switches and stops it. */
export function createHookServerParts(
  rowParts: StatusRowParts,
  paneParts: PaneStatusParts,
  ingestParts: StatusIngestParts
) {
  const {
    run,
    aliases,
    canonicalStatus,
    subscribers,
    terminals,
    watermarks,
    observedPanes,
    terminalHandles,
    promptSent,
    localHooks,
    rows,
    launchAuthority,
    lastStatusRestore,
    persistence,
    rowTiming,
    programStatus,
    continuations,
    helperKills,
    childWorkExpiry,
    modelWaits,
    transcriptPolls,
    pendingReads,
    identities,
    providerSessionRows,
    claudeViews,
    agentIdentities
  } = rowParts
  const { paneFences, paneGate, tmuxStatus, removal, teardown, presence, ownerChecks } = paneParts
  const {
    attributionDiagnostics,
    openCodeSessionBinding,
    localHookIngest,
    transcriptPrefetch,
    spool,
    openDialogs,
    claudeStatusLine
  } = ingestParts
  const claudeTypingDevice = new ClaudeTypingDeviceContext()
  const runtimeEnv = new HookServerRuntimeEnv({
    transport: () => run.transport,
    statusHooksEnabled: () => run.statusHooksEnabled,
    promptContextOn: () => claudeTypingDevice.isOn()
  })
  const transportInterference = createHookTransportInterferenceTracker((report) => {
    console.warn(describeHookTransportInterference(report))
    subscribers.emitTransportInterference(report)
  })
  const claudePermissionHooks = new ClaudePermissionHookHolds()
  const restored: RestoredStatus = new RestoredStatus({
    rows,
    restore: lastStatusRestore,
    persistence,
    terminals,
    observedPanes,
    removal,
    teardown,
    aliases,
    run,
    ownerLoaded: () => owner.load(),
    checkPresence: (paneKey) => presence.check(paneKey),
    subscribers
  })
  const owner = new StatusHookOwner({
    run,
    persistence,
    restored,
    modelWaits,
    openDialogs,
    launchAuthority,
    runtimeEnv,
    aliases,
    spool,
    presence,
    helperKills
  })
  const statusHooks = new StatusHookSwitch({
    run,
    localHooks,
    owner,
    helperKills,
    openCodeSessionBinding,
    continuations,
    claudeAgentViews: claudeViews.bridge,
    persistence,
    pendingReads
  })
  const requests = new HookRequestHandler({
    rows,
    run,
    owner,
    aliases,
    localHooks,
    subscribers,
    claudeViews,
    claudeStatusLine,
    claudePermissionHooks,
    claudeTypingDevice,
    tmuxStatus,
    ownerChecks,
    transcriptPrefetch,
    localHookIngest,
    attributionDiagnostics,
    transportInterference
  })
  const lifecycle = new HookServerLifecycle({
    run,
    owner,
    statusHooks,
    localHooks,
    runtimeEnv,
    identities,
    persistence,
    claudeViews,
    requests,
    helperKills,
    transcriptPolls,
    openCodeSessionBinding
  })

  const forgetCanonicalStatus = (): void => {
    canonicalStatus.reset()
    providerSessionRows.invalidate()
    agentIdentities.dropCanonical()
  }

  /** Quit retains status until chat teardown reads resumable child and background work. */
  const stop = (options?: { keepStatus?: boolean }): void => {
    lifecycle.abandonStart()
    continuations.cancelAll()
    claudeViews.bridge.close()
    claudePermissionHooks.drain()
    clearAgentToolCallInputs()
    programStatus.heldStops.landAll()
    // Terminal status may still have a pending write while hook ingress is disabled.
    if (run.statusHooksEnabled || persistence.isPending) {
      persistence.flushSync()
    }
    openCodeSessionBinding.stop()
    tmuxStatus.stop()
    lifecycle.close()
    run.resetEnv()
    subscribers.releaseSlots()
    transportInterference.reset()
    pendingReads.cancelAllReplies()
    modelWaits.clear()
    programStatus.clear()
    pendingReads.cancelAllTranscriptWork()
    childWorkExpiry.clear()
    openDialogs.stop()
    runtimeEnv.reset()
    identities.setStatusFilePath(null)
    persistence.close()
    agentIdentities.close()
    observedPanes.clear()
    terminalHandles.clear()
    providerSessionRows.invalidate()
    launchAuthority.clear()
    promptSent.clear()
    paneFences.clear()
    paneGate.clear()
    watermarks.clear()
    rowTiming.clear()
    aliases.clear()
    aliases.setPersistenceListener(null)
    owner.unload()
    // Leave the endpoint: stale files fail open, and unlinking can race another Orca instance.
    clearAllListenerCaches(rows.state)
    if (!options?.keepStatus) {
      forgetCanonicalStatus()
    }
    subscribers.clear()
  }

  const resetCachesForTests = (): void => {
    clearAllListenerCaches(rows.state)
    forgetCanonicalStatus()
    terminalHandles.clear()
    promptSent.clear()
    watermarks.clear()
  }

  return {
    runtimeEnv,
    claudePermissionHooks,
    claudeTypingDevice,
    restored,
    owner,
    statusHooks,
    requests,
    lifecycle,
    stop,
    resetCachesForTests
  }
}
