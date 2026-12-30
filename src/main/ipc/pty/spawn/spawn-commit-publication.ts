import {
  isResumableTuiAgent,
  normalizeAgentProviderSession
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { clearMigrationUnsupportedPtysForPaneKey } from '../../../agent-hooks/observations/migration-unsupported-pty-state'
import { registerPty } from '../../../memory/pty-registry'
import { spawnWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { publishSpawnAccount } from './spawn-account'
import {
  codexAccountOfSpawn,
  codexHomeOfSpawn,
  codexHomePathsEqual,
  codexReattachedHomeRouteField,
  recordCodexPaneAccountForSpawn
} from '../../../pty/host-env/codex-home'
import { closeStartupQueryAuthorityForPty } from '../../../providers/pty/registry'
import { recordTerminalMcpPaneForSpawn } from '../../../mcp-servers/terminal/terminal-mcp-panes'
import { commitAttachedPtySize } from '../delivery/attached-pty-size'
import { ptySizes } from '../delivery/visibility-state'
import { startGridToRecord } from '../../../runtime/terminal/layout/pane-grid-recording'
import { rememberPaneKeyForPty } from '../../../pty/pane/key-state'
import {
  pendingByPaneKey,
  pendingPtyIdBySerializerGeneration,
  rendererSerializerReadiness
} from '../pane/serializer-state'
import { seedTerminalRestoreRecordsFromSpawnResult } from '../pane/agent-session-owners'
import { seedResumeLaunchIdentityFromSpawn } from '../pane/resume-launch-identity'
import { track } from '../../../telemetry/client'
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
  runtime?.parts.records.noteTerminalSpawnCommit(
    { ...result, spawnRequestedAt: state.spawnRequestedAt },
    input.expectedSourceBinding
  )
  input.spawnTiming?.log(result.id, {
    daemon: state.isDaemonHostSpawn,
    reattach: result.isReattach ?? false
  })
  const settings = deps.getSettings?.()
  const account = publishCodexLaunch(input)
  const restore = publishSpawnAccount(
    state,
    input.paneKey,
    input.resumeArgvDropped,
    account,
    input.registration.rendererLaunchAuthority?.launchToken ??
      result.launchNote?.launchToken ??
      input.codexLaunchEnv?.ORCA_AGENT_LAUNCH_TOKEN,
    settings?.automaticAccountSwitching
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
    runtime?.parts.records.registerPreAllocatedHandleForPty(result.id, input.preAllocatedHandle)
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
    screens: runtime?.parts.screens
  })
  const start = result.isReattach
    ? null
    : startGridToRecord(
        result.coldRestore,
        committedSize,
        state.provisionalPtySize?.startGridUnmeasured ?? true
      )
  if (start) {
    runtime?.parts.views.notePaneStartGrid(result.id, start.grid, start.keepSaved)
  }
  if (state.effectiveSessionAppId !== undefined && state.effectiveSessionAppId !== result.id) {
    ptySizes.delete(state.effectiveSessionAppId)
  }
  beginSerializerIncarnation(result, input.paneKey)
  // Runtime list/read records remain main-owned even when renderer owns the emulator.
  seedTerminalRestoreRecordsFromSpawnResult(runtime, result)
  // Arm output detection from the launch command, matching renderer startup behavior.
  if (!state.stablePaneOwner) {
    runtime?.parts.records.noteTerminalSpawnCommand(result.id, state.launchCommand ?? null)
  }
  // Publish reverse pane lookup for hook titles and provider cleanup.
  const rememberedPaneKey = rememberPaneKeyForPty(
    result.id,
    input.paneKey,
    result.isReattach || result.agentSessionEnsure?.disposition === 'adopted'
  )
  // Emit agent_started only after confirmed spawn, with field validation at the telemetry boundary.
  if (args.telemetry && !state.stablePaneOwner) {
    recordAgentStartTelemetry(args.telemetry, 'pty', {
      settings,
      host: args.connectionId
        ? 'ssh'
        : state.codexSelectionTarget.runtime === 'wsl'
          ? 'wsl'
          : 'local',
      launchAgent: args.launchAgent,
      paneKey: rememberedPaneKey,
      freshStart: !result.isReattach && result.agentSessionEnsure?.disposition !== 'adopted'
    })
  }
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
    result,
    claudeAuth: state.claudeAuth,
    launchCommand: state.launchCommand
  })
  if (restore) {
    try {
      track('codex_account_restore', { outcome: restore })
    } catch {}
  }
  const boundTarget = spawnWorktreeTarget(
    input.registration.worktreeId ?? undefined,
    args.connectionId
  )
  if (boundTarget) {
    runtime?.parts.window.windowOwnership?.bindPty(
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
    runtime?.parts.usageLimits.reconcileHydratedTerminalLimit(input.paneKey)
  }
  return { kind: 'committed', result: input.response }
}

function publishCodexLaunch(input: PtySpawnCommitInput) {
  const { state } = input
  const { result, args } = state
  const account = state.isDaemonHostSpawn
    ? codexAccountOfSpawn({
        spawn: state.spawnOptions,
        preparedCodexHomePath: state.selectedCodexHomePath,
        preparedAccount: state.codexLaunchAccount,
        target: state.codexSelectionTarget
      })
    : null
  recordCodexPaneAccountForSpawn({
    ptyId: result.id,
    isDaemonHostSpawn: state.isDaemonHostSpawn,
    isReattach: result.isReattach === true,
    account
  })
  const launch = state.codexResumeLaunch
  const home = launch?.codexResumeHome
  const session = launch?.providerSession
  if (
    !result.isReattach &&
    !input.resumeArgvDropped &&
    home?.transcriptPath &&
    session?.transcriptPath === home.transcriptPath
  ) {
    // Local providers receive a direct home override. The daemon gets the final environment.
    const confirmed =
      codexHomePathsEqual(state.selectedCodexHomePath, home.codexHomePath) &&
      (!state.isDaemonHostSpawn ||
        (account && account.homeRoute === state.codexLaunchAccount?.homeRoute) ||
        (home.reconcileSharedRuntimeAuth &&
          codexHomePathsEqual(codexHomeOfSpawn(state.spawnOptions) ?? null, home.codexHomePath)))
    args.resumeProviderSession = confirmed ? session : { ...session, transcriptPath: undefined }
    if (confirmed && input.paneKey && args.launchAgent === 'codex' && !args.connectionId) {
      state.deps.runtime?.parts.resume.recordCodexLaunch(input.paneKey, result, session)
    }
    if (input.response.resumeProviderSession) {
      input.response.resumeProviderSession = args.resumeProviderSession
    }
  }
  return account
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
