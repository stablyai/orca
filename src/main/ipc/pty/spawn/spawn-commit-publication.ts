import {
  isResumableTuiAgent,
  normalizeAgentProviderSession
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentHookSettingsForOtherHost } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { agentKindToTuiAgent } from '../../../../shared/agent-status/identity/agent-kind'
import { agentKindSchema } from '../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { AgentHookStartHost } from '../../../../shared/telemetry/schemas/telemetry-agent-hook-event-schemas'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { agentHookHostSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import {
  agentHookProfile,
  agentHookSetupForLaunch,
  agentHookStartHooksState,
  noteFirstTerminalAgentStart
} from '../../../telemetry/agent-hook-telemetry'
import { clearMigrationUnsupportedPtysForPaneKey } from '../../../agent-hooks/observations/migration-unsupported-pty-state'
import { registerPty } from '../../../memory/pty-registry'
import { spawnWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { peekCodexPaneAccount } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { publishSpawnAccount } from './spawn-account'
import {
  codexReattachedHomeRouteField,
  recordCodexPaneAccountForSpawn
} from '../host-env/codex-home'
import { closeStartupQueryAuthorityForPty } from '../provider/registry'
import { recordTerminalMcpPaneForSpawn } from '../../../mcp-servers/terminal/terminal-mcp-panes'
import { commitAttachedPtySize } from '../delivery/attached-pty-size'
import { ptySizes } from '../delivery/visibility-state'
import { startGridToRecord } from '../../../runtime/terminal/layout/pane-grid-recording'
import { normalizeValidPaneKey, rememberPaneKeyForPty } from '../pane/key-state'
import {
  pendingByPaneKey,
  pendingPtyIdBySerializerGeneration,
  rendererSerializerReadiness
} from '../pane/serializer-state'
import { seedTerminalRestoreRecordsFromSpawnResult } from '../pane/agent-session-owners'
import { seedResumeLaunchIdentityFromSpawn } from '../pane/resume-launch-identity'
import { recordAgentStartTelemetry } from '../pane/spawn-telemetry'
import type { PtySpawnOutcome } from './spawn-outcome'
import type { PtySpawnCommitInput, PtySpawnCommitState } from './spawn-commit-assembly'

/** Window migration inputs: legacy and reminted spawn keys alias the pane's proven key. */
export type PtySpawnPaneKeyAliases = {
  legacySpawnPaneKey: { paneKey: string } | null
  migrationUnsupportedPaneKey: string | null
  opaqueRemintedSpawnPaneKey: string | null
}

/** Everything a registered spawn publishes, in one order for both lanes; nothing here awaits. */
export function publishCommittedPtySpawn(input: PtySpawnCommitInput): PtySpawnOutcome {
  const { state } = input
  const { deps, args, result } = state
  const runtime = deps.runtime
  runtime?.noteTerminalSpawnCommit?.(
    { ...result, spawnRequestedAt: state.spawnRequestedAt },
    input.expectedSourceBinding
  )
  input.spawnTiming?.log(result.id, {
    daemon: state.isDaemonHostSpawn,
    reattach: result.isReattach ?? false
  })
  recordCodexPaneAccountForSpawn({
    ptyId: result.id,
    isDaemonHostSpawn: state.isDaemonHostSpawn,
    isReattach: result.isReattach === true,
    pinnedByResume: state.codexResumeHomeSelected,
    launchCodexHomePath: state.selectedCodexHomePath,
    target: state.codexSelectionTarget,
    settings: deps.getSettings?.()
  })
  publishSpawnAccount(
    state,
    input.paneKey,
    input.resumeArgvDropped,
    state.isDaemonHostSpawn ? peekCodexPaneAccount(result.id) : null,
    input.registration.rendererLaunchAuthority?.launchToken ??
      result.launchNote?.launchToken ??
      input.codexLaunchEnv?.ORCA_AGENT_LAUNCH_TOKEN
  )
  recordTerminalMcpPaneForSpawn({
    ptyId: result.id,
    isReattach: result.isReattach === true,
    pane: state.terminalMcp
  })
  if (input.hiddenDelivery === 'renderer-scoped' && input.initiallyHidden) {
    markRendererScopedHiddenAtCommit(state)
  }
  if (input.preAllocatedHandle && !state.stablePaneOwner?.handle) {
    runtime?.registerPreAllocatedHandleForPty(result.id, input.preAllocatedHandle)
    if (state.agentTeamsLeaderHandle !== undefined) {
      // The registered handle now owns the Agent Teams leader this spawn prepared.
      state.agentTeamsLeaderHandle = null
    }
  }
  // Admission must precede reflow: a replaced spawn cannot resize its successor's model.
  const committedSize = commitAttachedPtySize({
    result,
    requested: { cols: args.cols, rows: args.rows },
    cachedBeforeAttach: state.provisionalPtySize?.cachedBeforeAttach,
    reflowHeadlessTerminalToPtyGrid: runtime?.reflowHeadlessTerminalToPtyGrid?.bind(runtime)
  })
  const start = result.isReattach
    ? null
    : startGridToRecord(
        result.coldRestore,
        committedSize,
        state.provisionalPtySize?.startGridUnmeasured ?? true
      )
  if (start) {
    runtime?.notePaneStartGrid?.(result.id, start.grid, start.keepSaved)
  }
  if (state.effectiveSessionAppId !== undefined && state.effectiveSessionAppId !== result.id) {
    ptySizes.delete(state.effectiveSessionAppId)
  }
  beginSerializerIncarnation(result, input.paneKey)
  // Runtime list/read records remain main-owned even when renderer owns the emulator.
  seedTerminalRestoreRecordsFromSpawnResult(runtime, result)
  // Arm output detection from the launch command, matching renderer startup behavior.
  if (!state.stablePaneOwner) {
    runtime?.noteTerminalSpawnCommand?.(result.id, state.launchCommand ?? null)
  }
  // Emit agent_started only after confirmed spawn, with field validation at the telemetry boundary.
  if (args.telemetry && !state.stablePaneOwner) {
    emitTerminalAgentStartTelemetry(state, input.paneKey)
  }
  // Publish reverse pane lookup for hook titles and provider cleanup.
  const rememberedPaneKey = rememberPaneKeyForPty(
    result.id,
    input.paneKey,
    result.isReattach || result.agentSessionEnsure?.disposition === 'adopted'
  )
  if (
    rememberedPaneKey &&
    !result.isReattach &&
    result.agentSessionEnsure?.disposition !== 'adopted'
  ) {
    const providerSession =
      !input.resumeArgvDropped && normalizeAgentProviderSession(args.resumeProviderSession)
    agentHookServer.retireSleepingPaneOnSpawn(
      rememberedPaneKey,
      providerSession && isResumableTuiAgent(args.launchAgent)
        ? { agentType: args.launchAgent, providerSession }
        : undefined
    )
  }
  if (input.paneKeyAliases) {
    registerSpawnPaneKeyAliases(result, input.paneKey, input.paneKeyAliases)
  }
  registerPty({
    ptyId: result.id,
    worktreeId: input.registration.worktreeId ?? null,
    sessionId: result.id,
    paneKey: rememberedPaneKey,
    pid:
      typeof result.pid === 'number' && Number.isFinite(result.pid) && result.pid > 0
        ? result.pid
        : null
  })
  // Rejected spawns must not leave a published resume identity.
  seedResumeLaunchIdentityFromSpawn({
    paneKey: input.paneKey,
    launchAgent: args.launchAgent,
    resumeProviderSession: args.resumeProviderSession,
    connectionId: args.connectionId,
    worktreeId: args.worktreeId,
    launchedAt: state.codexHomeLaunchStartedAt,
    resumeArgvDropped: input.resumeArgvDropped,
    result
  })
  const boundTarget = spawnWorktreeTarget(
    input.registration.worktreeId ?? undefined,
    args.connectionId
  )
  if (boundTarget) {
    runtime?.windowOwnership?.bindPty(
      result.id,
      workspaceIdentityOf(boundTarget.hostId, boundTarget.id)
    )
  }
  // Inventory cannot infer background/reattached PTYs from mounted views.
  deps.sendPtySpawnedToRenderer(result.id)
  deps.options?.onCodexHomePtySpawned?.({
    id: result.id,
    codexHomePath: state.selectedCodexHomePath,
    startedAt: state.codexHomeLaunchStartedAt,
    startedSequence: state.codexHomeLaunchStartedSequence,
    ...codexReattachedHomeRouteField(
      state.reattachedCodexHomeRoutes,
      result.id,
      result.isReattach === true
    ),
    ...(result.isReattach === true
      ? { reattached: true }
      : input.codexLaunchEnv
        ? { launchEnv: input.codexLaunchEnv }
        : {})
  })
  if (
    result.isReattach === true &&
    input.paneKey &&
    !args.connectionId &&
    state.codexSelectionTarget.runtime !== 'wsl'
  ) {
    runtime?.reconcileHydratedTerminalLimit?.(input.paneKey)
  }
  return { kind: 'committed', result: input.response }
}

function emitTerminalAgentStartTelemetry(state: PtySpawnCommitState, paneKey: string | null): void {
  const { args, deps, result } = state
  if (!args.telemetry) {
    return
  }
  const host: AgentHookStartHost = args.connectionId
    ? 'ssh'
    : state.codexSelectionTarget.runtime === 'wsl'
      ? 'wsl'
      : 'local'
  const settings = deps.getSettings?.()
  const parsedKind = agentKindSchema.safeParse(args.telemetry.agent_kind)
  const tuiAgent =
    args.launchAgent ?? (parsedKind.success ? agentKindToTuiAgent(parsedKind.data) : null)
  const effectiveHostSettings =
    host === 'wsl'
      ? agentHookHostSettings(settings, true)
      : host === 'ssh'
        ? agentHookSettingsForOtherHost(settings)
        : settings
  const hooks = settings
    ? agentHookStartHooksState(
        settings,
        effectiveHostSettings,
        host,
        tuiAgent,
        pendingAgentHookBirthProof() !== null
      )
    : undefined
  const tracked = recordAgentStartTelemetry(
    args.telemetry,
    'pty',
    settings
      ? {
          hook_profile: agentHookProfile(settings),
          hooks,
          hook_setup: agentHookSetupForLaunch(host, tuiAgent),
          host
        }
      : { host }
  )
  if (
    tracked &&
    host !== 'ssh' &&
    hooks === 'on' &&
    !result.isReattach &&
    result.agentSessionEnsure?.disposition !== 'adopted'
  ) {
    noteFirstTerminalAgentStart(normalizeValidPaneKey(paneKey))
  }
}

function markRendererScopedHiddenAtCommit(state: PtySpawnCommitState): void {
  const { id } = state.result
  const transition = state.deps.transitionSpawnHiddenRendererPtyDeliveryState
  // Refresh the pre-spawn hidden mark only after this incarnation survives its save.
  transition?.(id, true)
  if (state.preSpawnHiddenMarkId !== null && state.preSpawnHiddenMarkId !== id) {
    // Defense: never strand a mark on an id the provider renamed.
    transition?.(state.preSpawnHiddenMarkId, false)
  }
  // Record ownership before routing background pacing for a hidden agent's first flood.
  state.deps.syncPtyBackgroundedDelivery?.(id, 'spawn')
  closeStartupQueryAuthorityForPty(id)
}

function beginSerializerIncarnation(result: PtySpawnResult, paneKey: string | null): void {
  const pendingSerializer = paneKey ? pendingByPaneKey.get(paneKey) : undefined
  const inheritRendererReadiness =
    result.isReattach === true && !pendingSerializer && rendererSerializerReadiness.has(result.id)
  rendererSerializerReadiness.beginIncarnation(result.id, inheritRendererReadiness)
  // Teardown must settle only this spawn's serializer generation, never a later remount.
  if (pendingSerializer) {
    pendingPtyIdBySerializerGeneration.set(pendingSerializer.gen, result.id)
  }
}

function registerSpawnPaneKeyAliases(
  result: PtySpawnResult,
  paneKey: string | null,
  aliases: PtySpawnPaneKeyAliases
): void {
  if (aliases.legacySpawnPaneKey && aliases.migrationUnsupportedPaneKey) {
    agentHookServer.registerPaneKeyAlias(
      aliases.legacySpawnPaneKey.paneKey,
      aliases.migrationUnsupportedPaneKey,
      result.id,
      Date.now(),
      { authorityVerified: true }
    )
    clearMigrationUnsupportedPtysForPaneKey(aliases.migrationUnsupportedPaneKey)
  } else if (aliases.opaqueRemintedSpawnPaneKey && paneKey) {
    // Reminted $$ tokens are spawn-physical; alias them to the metadata-proven tab:leaf key.
    agentHookServer.registerPaneKeyAlias(
      aliases.opaqueRemintedSpawnPaneKey,
      paneKey,
      result.id,
      Date.now(),
      { authorityVerified: true }
    )
  } else if (paneKey && !result.isReattach) {
    clearMigrationUnsupportedPtysForPaneKey(paneKey)
  }
}
