import { provenSpawnResponse } from '../../../../shared/terminal/pty/lifecycle/terminal-spawn-response'
import {
  isNativeWindowsLocalPtySpawn,
  recordPtyEffectiveShell
} from '../../../runtime/terminal/output/terminal-model-query-authority'
import { normalizeValidPaneKey } from '../../../pty/pane/key-state'
import type { RuntimePtySpawnState } from './spawn-state'
import { startupCwdFallbackOutcome } from '../../../pty/host-env/spawn-startup-target'
import { commitPtySpawn } from '../spawn/spawn-commit-assembly'
import type { PtySpawnPaneBinding } from '../spawn/spawn-commit-binding'
import { spawnCommitBindingOrigin } from '../../../persistence/loading-store/terminal-bindings/pty-binding-span'
import { commitPtyWithOpenCodePromptIntent } from '../../../opencode/startup-prompts/opencode-startup-prompt-owner'
import { admitRendererAgentLaunchAuthority } from '../pane/launch-authority'
import { resumeSpawnRefusal } from '../../../pty/host-env/saved-resume-admission'

export async function commitRuntimePtySpawn(ctx: RuntimePtySpawnState) {
  return commitPtyWithOpenCodePromptIntent(ctx, () => {
    const args = ctx.args
    const startupCwdFallback = startupCwdFallbackOutcome(ctx.startupCwdFallback, ctx.result)
    // Fallback may follow an access error; only proven absence authorizes changing the saved folder.
    const correctStartupCwd = startupCwdFallback ? ctx.correctStartupCwd : undefined
    const ensure = ctx.result.agentSessionEnsure
    const isFreshSpawn = ctx.result.isReattach !== true && ensure?.disposition !== 'adopted'
    if (!args.connectionId) {
      recordPtyEffectiveShell(
        ctx.result.id,
        ctx.result.wslDistro ? 'wsl.exe' : isFreshSpawn ? ctx.daemonShellOverride : undefined
      )
    }
    return commitPtySpawn({
      state: ctx,
      nativeWindowsConptySpawn: isNativeWindowsLocalPtySpawn({
        connectionId: args.connectionId,
        cwd: args.cwd,
        shellOverride: ctx.daemonShellOverride
      }),
      seedPaneKey: ctx.spawnIdentityPaneKey,
      paneBinding: runtimeSpawnPaneBinding(ctx, correctStartupCwd),
      expectedSourceBinding: ctx.hostSessionBinding?.expectedSourceBinding,
      adoptedAgentSession: ensure?.disposition === 'adopted' ? ensure : undefined,
      registration: {
        store: ctx.hostSessionBinding?.store ?? ctx.deps.store,
        worktreeId: args.worktreeId,
        shellOverride: ctx.daemonShellOverride,
        rendererLaunchAuthority: resumeSpawnRefusal(ctx.resumeAdmission)
          ? null
          : admitRendererAgentLaunchAuthority({
              launchToken: args.launchToken,
              spawnEnv: ctx.spawnOptions.env ?? ctx.env,
              launchAgent: args.launchAgent,
              launchConfig: args.launchConfig,
              isReattach: !isFreshSpawn,
              hasStablePaneOwner: ctx.stablePaneOwner !== null,
              incarnationId: ctx.result.incarnationId
            }),
        launchedAgent: null,
        // Keep freshSpawn false: runtime splits and shells still record their own launch facts after spawn.
        freshSpawn: false
      },
      preAllocatedHandle: args.preAllocatedHandle,
      // Runtime spawns bypass renderer IPC; publish reverse pane lookup for hooks and cleanup.
      paneKey: normalizeValidPaneKey(ctx.env?.ORCA_PANE_KEY),
      resumeArgvDropped: ctx.codexResumeArgvDropped,
      codexLaunchEnv: ctx.env,
      initiallyHidden: args.initiallyHidden === true,
      hiddenDelivery: 'runtime-owned',
      response: {
        ...provenSpawnResponse(ctx.result, ctx.provedSnapshotSeq, ctx.earlyOutput),
        savedStartupCwd: correctStartupCwd ?? ctx.requestedCwd,
        ...(startupCwdFallback ? { startupCwdFallback } : {})
      }
    })
  })
}

function runtimeSpawnPaneBinding(
  ctx: RuntimePtySpawnState,
  correctStartupCwd: string | undefined
): PtySpawnPaneBinding | undefined {
  if (!ctx.hostSessionBinding) {
    return undefined
  }
  const { store, worktreeId, tabId, leafId, expectedSourceBinding, placement } =
    ctx.hostSessionBinding
  const savedStartupCwd = correctStartupCwd ?? ctx.requestedCwd
  return {
    store,
    binding: {
      worktreeId,
      tabId,
      leafId,
      ptyId: ctx.result.id,
      // The runtime wrote the pane before spawning; a pane gone by now was closed meanwhile.
      mayCreate: false,
      ...(ctx.result.incarnationId ? { incarnationId: ctx.result.incarnationId } : {}),
      ...(savedStartupCwd ? { startupCwd: savedStartupCwd } : {}),
      ...(correctStartupCwd ? { correctStartupCwd } : {}),
      ...(expectedSourceBinding ? { expectedSourceBinding } : {}),
      ...(placement ? { placement } : {}),
      origin: spawnCommitBindingOrigin(ctx.result, expectedSourceBinding)
    },
    absentOwner: ctx.args.paneSpawnOperation?.absentOwner,
    refusal: 'terminal_split_source_not_found',
    failureLog: '[pty] failed to persist runtime PTY binding after spawn:'
  }
}
