import { runPtySpawn, normalizePtySpawnSessionId } from '../spawn/spawn-operation'
import { requireAcceptedSpawn } from '../spawn/spawn-outcome'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { prepareRuntimePtySpawn } from './spawn-preflight'
import { applyAgentLaunchPluginHook } from '../spawn/spawn-agent-launch-plugin-hook'
import { buildRuntimePtySpawnOptions } from './spawn-options'
import { commitRuntimePtySpawn } from './spawn-commit'
import { createRuntimePtySpawnState, type RuntimePtySpawnArgs } from './spawn-state'
import {
  rememberWindowsFallbackLockProvenPty,
  takeRuntimeWindowsFallbackSpawn
} from '../host-env/codex-restart-runtime'
import { keepsAbsentBindingForSwap } from '../ipc/spawn-absent-binding-swap'
import { formatParkedHeadlessSeed } from '../../../runtime/terminal/recovery/parked-terminal-scrollback'
import {
  commitRuntimeSpawnHiddenDelivery,
  markRuntimeSpawnHiddenBeforeSpawn,
  releaseRuntimeSpawnPreSpawnHiddenMark
} from './spawn-hidden-delivery'

/** Runtime projection stays inside the admitted start, so a rejected start withdraws its new pane. */
export async function spawnPtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  request: RuntimePtySpawnArgs
) {
  const args = { ...request, sessionId: normalizePtySpawnSessionId(request.sessionId) }
  const ctx = createRuntimePtySpawnState(deps, args)
  const outcome = await runPtySpawn({
    state: ctx,
    prepare: async () => {
      ctx.args = await applyAgentLaunchPluginHook(ctx.args, deps.runtime)
      await prepareRuntimePtySpawn(ctx)
      await buildRuntimePtySpawnOptions(ctx)
    },
    facts: () => ({
      sessionId: ctx.sessionId,
      savedResumePaneKey: ctx.spawnIdentityPaneKey,
      launchConfig: ctx.args.launchConfig,
      suppressRefusedLaunch: () => {
        ctx.launchCommand = undefined
        ctx.env = ctx.spawnOptions.env
        ctx.antigravityLaunchAccountId = undefined
        ctx.antigravityLaunchSelectionRevision = undefined
      },
      paneKey: ctx.spawnIdentityPaneKey,
      preAllocatedHandle: args.preAllocatedHandle,
      replacedPaneOwner: ctx.replacedPaneOwner,
      beforeProviderSpawn: () => {
        args.onBeforeProviderSpawn?.()
        // For degraded in-process providers, seed main's headless model before live output can race it.
        if (args.historySeed && !ctx.isDaemonHostSpawn && ctx.sessionId) {
          deps.runtime?.seedHeadlessTerminal(
            ctx.sessionId,
            formatParkedHeadlessSeed(args.historySeed),
            { cols: args.historySeed.cols, rows: args.historySeed.rows }
          )
        }
        markRuntimeSpawnHiddenBeforeSpawn(ctx)
      },
      reportPtySpawnCommitted: () => ctx.reportPtySpawnCommitted()
    }),
    commit: () => {
      if (!ctx.result.isReattach) {
        Object.assign(ctx.result, {
          ...(ctx.agentResumeUnavailable ? { agentResumeUnavailable: true as const } : {}),
          ...(ctx.antigravityAccountNotice
            ? { antigravityAccountNotice: ctx.antigravityAccountNotice }
            : {}),
          launchConfig: ctx.args.launchConfig,
          launchAgent: ctx.args.launchAgent,
          launchToken: ctx.args.launchToken,
          resumeProviderSession: ctx.codexResumeArgvDropped
            ? undefined
            : ctx.args.resumeProviderSession
        })
      }
      return commitRuntimePtySpawn(ctx)
    },
    onCommitted: () => commitRuntimeSpawnHiddenDelivery(ctx),
    releaseHiddenMark: () => releaseRuntimeSpawnPreSpawnHiddenMark(ctx),
    // A restart's dead binding stays until the fresh bind swaps it, so the pane is never shown unbound.
    adoption: () => ({
      completed: args.adoptedStablePane,
      keepAbsentBinding: keepsAbsentBindingForSwap(ctx)
    })
  })
  const result = requireAcceptedSpawn(outcome)
  if (takeRuntimeWindowsFallbackSpawn(ctx) && result.id) {
    rememberWindowsFallbackLockProvenPty(result.id)
  }
  let stablePaneOwner = result.stablePaneOwner
  if (outcome.owner && args.worktreeId) {
    const handle = stablePaneOwner?.handle ?? outcome.owner.handle ?? args.preAllocatedHandle
    if (!handle) {
      throw new Error('terminal_pane_owner_unknown')
    }
    stablePaneOwner = { handle, tabId: outcome.owner.tabId, leafId: outcome.owner.leafId }
  }
  return {
    ...result,
    wslDistro: result.wslDistro ?? undefined,
    ...(stablePaneOwner ? { stablePaneOwner } : {}),
    ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
    ...(result.startupCwdFallback ? { startupCwdFallback: result.startupCwdFallback } : {})
  }
}
