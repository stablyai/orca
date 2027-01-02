import { runPtySpawn, normalizePtySpawnSessionId } from '../spawn/spawn-operation'
import { requireAcceptedSpawn } from '../spawn/spawn-outcome'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { prepareRuntimePtySpawn } from './spawn-preflight'
import { applyAgentLaunchPluginHook } from '../spawn/spawn-agent-launch-plugin-hook'
import { buildRuntimePtySpawnOptions } from './spawn-options'
import { commitRuntimePtySpawn } from './spawn-commit'
import {
  createRuntimePtySpawnState,
  takeRuntimeWindowsFallbackSpawn,
  type RuntimePtySpawnArgs
} from './spawn-state'
import {
  rememberWindowsFallbackLockProvenPty,
  type RuntimeCodexRestartEntry,
  takeRuntimeCodexAccountRestart
} from '../../../pty/host-env/codex-restart-runtime'
import { ptySpawnPaneFromIds } from '../../../pty/host-env/spawn-pane-env'
import { keepsAbsentBindingForSwap } from '../spawn/spawn-absent-binding-swap'
import {
  commitRuntimeSpawnHiddenDelivery,
  markRuntimeSpawnHiddenBeforeSpawn,
  releaseRuntimeSpawnPreSpawnHiddenMark
} from './spawn-hidden-delivery'
import { isRestoreSpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import {
  admitPtyLaunchOptions,
  collectExplicitEnvKeys,
  hasExecutionShellArgs
} from '../../../storage-admission'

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
        ctx.args = await applyAgentLaunchPluginHook(ctx.args, deps.runtime)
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
      const launchCommand = ctx.spawnOptions.command ?? ctx.launchCommand ?? ctx.args.command
      const isResumeOrRestore =
        isRestoreSpawnIntent(ctx.args.spawnIntent) || Boolean(ctx.args.resumeProviderSession)
      const isManagedWorkspace = Boolean(ctx.args.worktreeId)
      const shellArgs = ctx.spawnOptions.terminalShellArgs
      const trustedRecoveryShell =
        !ctx.args.launchAgent &&
        !launchCommand?.trim() &&
        !isResumeOrRestore &&
        !isManagedWorkspace &&
        !hasExecutionShellArgs(shellArgs)
      ctx.spawnOptions = {
        ...ctx.spawnOptions,
        isManagedWorkspace,
        isResumeOrRestore,
        trustedRecoveryShell
      }
      if (!ctx.args.connectionId) {
        const admitted = await admitPtyLaunchOptions({
          route: 'pty-runtime',
          sessionId: ctx.sessionId ?? ctx.args.sessionId,
          launchAgent: ctx.args.launchAgent,
          command: launchCommand,
          ...(shellArgs ? { shellArgs } : {}),
          isResumeOrRestore,
          isManagedWorkspace,
          trustedRecoveryShell,
          cwd: ctx.spawnOptions.cwd ?? ctx.cwd ?? '',
          env: ctx.spawnOptions.env ?? {},
          explicitEnvKeys: collectExplicitEnvKeys(ctx.args.env, ctx.args.envToDelete),
          ...(ctx.args.signal ? { signal: ctx.args.signal } : {})
        })
        if (admitted.decision?.status === 'admitted') {
          ctx.cwd = admitted.cwd
          ctx.spawnOptions = {
            ...ctx.spawnOptions,
            cwd: admitted.cwd,
            env: admitted.env
          }
          ctx.env = ctx.spawnOptions.env
        }
      }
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
