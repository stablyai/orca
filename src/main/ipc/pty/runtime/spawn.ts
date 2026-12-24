import { runPtySpawn, normalizePtySpawnSessionId } from '../spawn/spawn-operation'
import { requireAcceptedSpawn } from '../spawn/spawn-outcome'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { prepareRuntimePtySpawn } from './spawn-preflight'
import { applyAgentLaunchPluginHook } from '../spawn/spawn-agent-launch-plugin-hook'
import { resolveLaunchHookShell } from '../spawn/agent-launch-hook-shell'
import { resolvePlainTerminalProjectRuntime } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { buildRuntimePtySpawnOptions } from './spawn-options'
import { commitRuntimePtySpawn } from './spawn-commit'
import { createRuntimePtySpawnState, type RuntimePtySpawnArgs } from './spawn-state'
import {
  rememberWindowsFallbackLockProvenPty,
  type RuntimeCodexRestartEntry,
  takeRuntimeCodexAccountRestart,
  takeRuntimeWindowsFallbackSpawn
} from '../host-env/codex-restart-runtime'
import { ptySpawnPaneFromIds } from '../host-env/spawn-pane-env'
import { keepsAbsentBindingForSwap } from '../ipc/spawn-absent-binding-swap'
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
  let launchSessionOptions = args.appliedSessionOptions
  let pluginHookApplied = false
  let codexAccountRestart: RuntimeCodexRestartEntry | undefined
  const outcome = await runPtySpawn({
    state: ctx,
    prepare: async () => {
      if (!pluginHookApplied) {
        pluginHookApplied = true
        const planned = ctx.args.command
        ctx.args = await applyAgentLaunchPluginHook(ctx.args, deps.runtime, () =>
          resolveLaunchHookShell({
            connectionId: ctx.args.connectionId,
            plannedPty: ctx.args.launchRuntime?.pty,
            shellOverride: ctx.args.shellOverride,
            projectRuntime: resolvePlainTerminalProjectRuntime(
              deps.store,
              ctx.args.worktreeId,
              ctx.args.resolvedWorkspace,
              ctx.args.tabId,
              ctx.args.connectionId
            ),
            getSettings: deps.getSettings
          })
        )
        if (!ctx.args.connectionId && ctx.args.launchAgent === 'codex') {
          codexAccountRestart = takeRuntimeCodexAccountRestart(
            ptySpawnPaneFromIds(ctx.args)?.paneKey
          )
        }
        // A plugin's own command may not apply the planned options.
        if (ctx.args.command !== planned) {
          launchSessionOptions = undefined
        }
      }
      await prepareRuntimePtySpawn(ctx, codexAccountRestart)
      await buildRuntimePtySpawnOptions(ctx)
    },
    facts: () => ({
      sessionId: ctx.sessionId,
      savedResumePaneKey: ctx.spawnIdentityPaneKey,
      launchConfig: ctx.args.launchConfig,
      launchSessionOptions,
      suppressRefusedLaunch: () => {
        ctx.launchCommand = undefined
        launchSessionOptions = undefined
        ctx.env = ctx.spawnOptions.env
        ctx.antigravityLaunchAccountId = undefined
        ctx.antigravityLaunchSelectionRevision = undefined
      },
      paneKey: ctx.spawnIdentityPaneKey,
      preAllocatedHandle: args.preAllocatedHandle,
      replacedPaneOwner: ctx.replacedPaneOwner,
      beforeProviderSpawn: () => {
        if (args.assertManualResume) {
          if (
            !ctx.args.resumeProviderSession ||
            ctx.codexResumeArgvDropped ||
            ctx.agentResumeUnavailable ||
            !ctx.launchCommand
          ) {
            throw new Error('pane_restart_resume_unavailable')
          }
          args.assertManualResume()
        }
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
