import { goesOnAfterAgent } from '../../../runtime/terminal/input/terminal-command-paint-record'
import type { PtySpawnOutcome } from '../spawn/spawn-outcome'
import { provenSpawnResponse } from '../../../../shared/terminal/pty/lifecycle/terminal-spawn-response'
import { admitRendererAgentLaunchAuthority } from '../pane/launch-authority'
import { resolveLaunchedAgent } from '../../../runtime/terminal/launch/runtime-agent-launch-resolution'
import type { PtyIpcSpawnState } from './spawn-state'
import { startupCwdFallbackOutcome } from '../../../pty/host-env/spawn-startup-target'
import { commitPtySpawn } from '../spawn/spawn-commit-assembly'
import type { PtySpawnPaneBinding } from '../spawn/spawn-commit-binding'
import { spawnCommitBindingOrigin } from '../../../persistence/loading-store/terminal-bindings/pty-binding-span'
import { parseTerminalPanePlacement } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-placement'
import { commitPtyWithOpenCodePromptIntent } from '../../../opencode/startup-prompts/opencode-startup-prompt-owner'
import { resumeSpawnRefusal, savedResumeResult } from '../../../pty/host-env/saved-resume-admission'
import { markClaudePtySpawnedForAuth } from '../claude-pinned-spawn'
import {
  getPtyEffectiveShell,
  recordPtyEffectiveShell
} from '../../../runtime/terminal/output/terminal-model-query-authority'

export async function commitPtyIpcSpawn(ctx: PtyIpcSpawnState): Promise<PtySpawnOutcome> {
  return commitPtyWithOpenCodePromptIntent(ctx, () => {
    const args = ctx.args
    // IPC workspace identity is untrusted; the actual provider result supplies memory identity.
    const worktreeId =
      typeof args.worktreeId === 'string' &&
      args.worktreeId.length > 0 &&
      args.worktreeId.length <= 512
        ? args.worktreeId
        : null
    const response = ipcSpawnResponse(ctx)
    // Why the refusal check: a refused resume starts a plain shell, not the pinned Claude.
    if (ctx.isClaudeLaunch && !ctx.stablePaneOwner && !resumeSpawnRefusal(ctx.resumeAdmission)) {
      markClaudePtySpawnedForAuth(ctx.result, ctx.claudeAuth, args.launchConfig?.claudeAccountId)
    }
    const freshSpawn = ctx.result.isReattach !== true && ctx.stablePaneOwner === null
    if (!args.connectionId) {
      const shellToRecord = ctx.result.wslDistro
        ? 'wsl.exe'
        : freshSpawn
          ? ctx.effectiveShellOverride
          : undefined
      recordPtyEffectiveShell(ctx.result.id, shellToRecord)
    }
    return commitPtySpawn({
      state: ctx,
      nativeWindowsConptySpawn: ctx.nativeWindowsConptySpawn,
      seedPaneKey: ctx.validatedPaneKey,
      paneBinding: ipcSpawnPaneBinding(ctx),
      registration: {
        store: ctx.deps.store,
        worktreeId,
        shellOverride: ctx.effectiveShellOverride,
        rendererLaunchAuthority: admitRendererAgentLaunchAuthority({
          launchToken: args.launchToken,
          spawnEnv: ctx.spawnEnv,
          launchAgent: args.launchAgent,
          launchConfig: ctx.effectiveLaunchConfig,
          isReattach: ctx.result.isReattach === true,
          hasStablePaneOwner: ctx.stablePaneOwner !== null,
          incarnationId: ctx.result.incarnationId
        }),
        launchedAgent: freshSpawn ? resolveLaunchedAgent(args.command, args.launchAgent) : null,
        launchHasMoreSteps: freshSpawn && !!args.command && goesOnAfterAgent(args.command),
        freshSpawn
      },
      preAllocatedHandle: ctx.preAllocatedHandle,
      spawnTiming: ctx.spawnTiming,
      paneKey: ctx.validatedPaneKey,
      paneKeyAliases: {
        legacySpawnPaneKey: ctx.legacySpawnPaneKey,
        migrationUnsupportedPaneKey: ctx.migrationUnsupportedPaneKey,
        opaqueRemintedSpawnPaneKey: ctx.opaqueRemintedSpawnPaneKey
      },
      resumeArgvDropped: ctx.codexResumeLaunch.droppedResumeArgv,
      codexLaunchEnv: ctx.baseEnv,
      initiallyHidden: ctx.initiallyHidden,
      hiddenDelivery: 'renderer-scoped',
      response
    })
  })
}

function ipcSpawnPaneBinding(ctx: PtyIpcSpawnState): PtySpawnPaneBinding | undefined {
  const args = ctx.args
  // Persist the binding before acknowledging spawn so the renderer debounce cannot orphan history.
  if (
    !ctx.deps.store ||
    typeof args.worktreeId !== 'string' ||
    typeof args.tabId !== 'string' ||
    ctx.validatedLeafId === null
  ) {
    return undefined
  }
  const startupCwd = startupCwdFallbackOutcome(ctx.startupCwdFallback, ctx.result)
    ? (ctx.correctStartupCwd ?? ctx.requestedCwd)
    : ctx.requestedCwd
  const placement = parseTerminalPanePlacement(args.placement)
  return {
    store: ctx.deps.store,
    binding: {
      worktreeId: args.worktreeId,
      tabId: args.tabId,
      leafId: ctx.validatedLeafId,
      ptyId: ctx.result.id,
      ...(ctx.result.incarnationId ? { incarnationId: ctx.result.incarnationId } : {}),
      ...(startupCwd ? { startupCwd } : {}),
      ...(placement ? { placement } : {}),
      ...(ctx.paneSpawnOperation?.mustExist ? { mayCreate: false } : {}),
      origin: spawnCommitBindingOrigin(ctx.result)
    },
    absentOwner: ctx.paneSpawnOperation?.absentOwner,
    refusal: 'terminal_pane_owner_changed',
    failureLog: '[pty] failed to persist PTY binding after spawn:'
  }
}

function ipcSpawnResponse(ctx: PtyIpcSpawnState) {
  const args = ctx.args
  const { startupCwdSource: _startupCwdSource, ...providerResult } = ctx.result
  const startupCwdFallback = startupCwdFallbackOutcome(ctx.startupCwdFallback, ctx.result)
  const cachedShell = getPtyEffectiveShell(ctx.result.id)
  const effectiveShellOverride = !args.connectionId
    ? ctx.result.wslDistro
      ? 'wsl.exe'
      : ctx.result.isReattach
        ? ctx.result.wslDistro === null
          ? cachedShell && !/(?:^|[/\\])wsl(?:\.exe)?$/i.test(cachedShell)
            ? cachedShell
            : undefined
          : cachedShell
        : ctx.effectiveShellOverride
    : undefined
  return {
    ...provenSpawnResponse(providerResult, ctx.provedSnapshotSeq, ctx.earlyOutput),
    ...(effectiveShellOverride ? { effectiveShellOverride } : {}),
    ...(!ctx.result.isReattach && !resumeSpawnRefusal(ctx.resumeAdmission)
      ? {
          launchAgent: args.launchAgent,
          launchToken: typeof args.launchToken === 'string' ? args.launchToken : undefined,
          resumeProviderSession: ctx.codexResumeLaunch.droppedResumeArgv
            ? undefined
            : args.resumeProviderSession
        }
      : {}),
    ...(!ctx.result.isReattach && ctx.effectiveLaunchConfig
      ? { launchConfig: ctx.effectiveLaunchConfig }
      : {}),
    ...(!ctx.result.isReattach && ctx.antigravityAccountNotice
      ? { antigravityAccountNotice: ctx.antigravityAccountNotice }
      : {}),
    ...(startupCwdFallback ? { startupCwdFallback } : {}),
    ...resumeDisposition(ctx)
  }
}

/** What became of a requested resume, on every result the renderer receives. */
function resumeDisposition(ctx: PtyIpcSpawnState) {
  // Why: the pane asked to resume and got a fresh session instead; only the
  // renderer can say so, and a reattach never ran this launch command.
  if (ctx.result.isReattach) {
    return {}
  }
  const refusal = resumeSpawnRefusal(ctx.resumeAdmission)
  return {
    ...(ctx.codexResumeLaunch.notifyResumeUnavailable || refusal
      ? { agentResumeUnavailable: true as const }
      : {}),
    ...savedResumeResult(ctx.resumeAdmission)
  }
}
