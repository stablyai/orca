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
import { replacementAgentAccessRequired } from '../spawn/replacement-agent-access'
import { clearProviderPtyState } from '../provider/state-cleanup'
import {
  commitRuntimeSpawnHiddenDelivery,
  markRuntimeSpawnHiddenBeforeSpawn,
  releaseRuntimeSpawnPreSpawnHiddenMark
} from './spawn-hidden-delivery'

export function assertRuntimeReplacementAgentAccess(
  deps: PtyRuntimeControllerDeps,
  request: RuntimePtySpawnArgs,
  useSelectedAccount = false,
  codexHomes?: readonly string[]
): Promise<void> | undefined {
  if (!replacementAgentAccessRequired(deps.store, request)) {
    return undefined
  }
  return (async () => {
    const ctx = createRuntimePtySpawnState(
      {
        ...deps,
        prepareCodexResumeHome: (args) =>
          deps.prepareCodexResumeHome({
            ...args,
            accessCheckOnly: true,
            ...(useSelectedAccount && { useSelectedAccount: true })
          })
      },
      { ...request, env: request.env && { ...request.env } }
    )
    try {
      ctx.args = await applyAgentLaunchPluginHook(ctx.args, deps.runtime)
      await prepareRuntimePtySpawn(ctx)
      await buildRuntimePtySpawnOptions(ctx, true)
      await ctx.recheckAgentAccess?.(codexHomes)
    } finally {
      if (ctx.callerRequestedSessionId === undefined && ctx.sessionId) {
        clearProviderPtyState(ctx.sessionId)
      }
    }
  })()
}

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
      assertAgentAccess: () =>
        ctx.deps.store?.getSettings().agentAccessPolicy === undefined
          ? undefined
          : ctx.recheckAgentAccess?.(),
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
