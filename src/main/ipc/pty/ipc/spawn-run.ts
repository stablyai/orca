import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '#shared/agent-launch/contracts/agent-launch-pane-verdict'
import { requireAcceptedSpawn } from '../spawn/spawn-outcome'
import { runPtySpawn, normalizePtySpawnSessionId } from '../spawn/spawn-operation'
import { checkPtyIpcLaunchPane, resolveEarlyPaneKey } from './spawn-begin'
import { stopReplacedPaneOwner } from '../pane/pane-owner-replacement'
import { keepsAbsentBindingForSwap } from '../spawn/spawn-absent-binding-swap'
import { planPaneAgentLaunch } from './spawn-agent-launch'
import { applyAgentLaunchPluginHook } from '../spawn/spawn-agent-launch-plugin-hook'
import { endPaneAgentLaunch } from './spawn-agent-launch-end'
import { preparePtyIpcSpawnPreflight } from './spawn-preflight'
import { assemblePtyIpcSpawnEnv } from './spawn-env'
import { preparePtyIpcQoderCommand } from './spawn-qoder-command'
import { buildPtyIpcSpawnOptions } from './spawn-options'
import { attachOnlyViewOf } from '../../../pty/delivery/attach-only-view'
import { commitPtyIpcSpawn } from './spawn-commit'
import { createPtyIpcSpawnState } from './spawn-state'
import { triggerPtySpawnPushTargetMaterialization } from './spawn-push-target-materialization'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from '../spawn/spawn-types'
import { refuseClosedPaneSpawn } from '../../../pty/pane/closed-pane-spawn-refusal'
import { resolveStablePaneOwner } from '../pane/stable-owner'
import { excludeReplacedPaneOwner } from '../pane/replaced-pane-owner'
import {
  prepareWindowsCodexAccountRestart,
  rememberWindowsFallbackLockProvenPty
} from '../../../pty/host-env/codex-restart-runtime'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { PreparedCodexResumeHome } from '../../../pty/host-env/codex-resume'
import { isRestoreSpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import {
  admitPtyLaunchOptions,
  collectExplicitEnvKeys,
  hasExecutionShellArgs
} from '../../../storage-admission'

async function replacePty(
  ctx: ReturnType<typeof createPtyIpcSpawnState>,
  replacesPtyId: string,
  validateAttach: (id: string) => void
): Promise<{ prepared: PreparedCodexResumeHome | null } | null> {
  const { deps, args } = ctx
  const resumesAgent =
    !args.connectionId && normalizeAgentProviderSession(args.resumeProviderSession) !== null
  const stop = async () => {
    ctx.replacedPaneOwner = await stopReplacedPaneOwner(deps, {
      replacesPtyId,
      validateAttach,
      paneKey: resolveEarlyPaneKey(args),
      worktreeId: args.worktreeId,
      connectionId: args.connectionId,
      resumesAgent
    })
  }
  if (args.launchAgent !== 'codex' || args.connectionId) {
    await stop()
    return null
  }
  return prepareWindowsCodexAccountRestart({
    replacesPtyId,
    resumeProviderSession: args.resumeProviderSession,
    command: args.command,
    launchEnv: args.env,
    shareHistoryAcrossAccounts: deps.getSettings?.()?.codexShareHistoryAcrossAccounts !== false,
    prepareCodexResumeHome: deps.prepareCodexResumeHome,
    stop,
    hasStopResult: () => Boolean(ctx.replacedPaneOwner)
  })
}

export async function runPtyIpcSpawn(
  deps: PtySpawnIpcDeps,
  request: PtySpawnIpcArgs,
  deferredStartupPromise?: Promise<void>,
  mayAttach?: (id: string) => boolean
) {
  const args = { ...request, sessionId: normalizePtySpawnSessionId(request.sessionId) }
  const ctx = createPtyIpcSpawnState(deps, args)
  ctx.deferredStartupPromise = deferredStartupPromise
  const validateAttach = (ptyId: string | undefined): void => {
    if (mayAttach && (!ptyId || !mayAttach(ptyId))) {
      throw new Error('terminal_pane_owner_changed')
    }
  }
  const validateRestore = () => {
    if (args.sessionId) {
      validateAttach(args.sessionId)
    }
  }
  validateRestore()
  const admit = () => {
    triggerPtySpawnPushTargetMaterialization(deps, args)
    return checkPtyIpcLaunchPane(ctx)
  }
  const admission = args.replacesPtyId === undefined ? admit() : undefined
  let plannedAgentAndPlugin = false
  const outcome = await runPtySpawn({
    state: ctx,
    admission,
    prepare: async () => {
      if (!plannedAgentAndPlugin) {
        plannedAgentAndPlugin = true
        ctx.earlyStablePaneOwner = excludeReplacedPaneOwner(
          resolveStablePaneOwner(
            deps.runtime,
            deps.store,
            resolveEarlyPaneKey(ctx.args),
            ctx.args.worktreeId,
            ctx.args.connectionId
          ),
          ctx.replacedPaneOwner
        )
        ctx.earlyWorktreeId = ctx.args.worktreeId
        if (ctx.args.agentLaunch !== undefined) {
          await planPaneAgentLaunch(ctx)
        }
        if (!ctx.earlyStablePaneOwner) {
          const planned = ctx.args.command
          ctx.args = await applyAgentLaunchPluginHook(ctx.args, deps.runtime)
          // A plugin's own command may not apply the planned options.
          if (ctx.args.command !== planned) {
            ctx.launchSessionOptions = undefined
          }
        }
      }
      if (ctx.deferredStartupPromise) {
        await ctx.deferredStartupPromise
      }
      validateRestore()
      await preparePtyIpcSpawnPreflight(ctx)
      await assemblePtyIpcSpawnEnv(ctx)
      await preparePtyIpcQoderCommand(ctx)
      await buildPtyIpcSpawnOptions(ctx, validateRestore)
      const launchCommand = ctx.spawnOptions.command ?? ctx.launchCommand ?? ctx.args.command
      const isResumeOrRestore =
        isRestoreSpawnIntent(ctx.args.spawnIntent) ||
        normalizeAgentProviderSession(ctx.args.resumeProviderSession) !== null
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
          route: 'pty-ipc',
          sessionId: ctx.effectiveSessionId ?? ctx.args.sessionId,
          launchAgent: ctx.args.launchAgent,
          command: launchCommand,
          ...(shellArgs ? { shellArgs } : {}),
          isResumeOrRestore,
          isManagedWorkspace,
          trustedRecoveryShell,
          cwd: ctx.spawnOptions.cwd ?? ctx.cwd ?? '',
          env: ctx.spawnOptions.env ?? {},
          explicitEnvKeys: collectExplicitEnvKeys(ctx.args.env, ctx.combinedEnvToDelete)
        })
        if (admitted.decision?.status === 'admitted') {
          ctx.cwd = admitted.cwd
          ctx.spawnOptions = {
            ...ctx.spawnOptions,
            cwd: admitted.cwd,
            env: admitted.env
          }
          ctx.spawnEnv = ctx.spawnOptions.env
        }
      }
    },
    facts: () => ({
      validateDispatch: () => {
        if (args.sessionId || attachOnlyViewOf(ctx.args)) {
          validateAttach(ctx.spawnOptions.sessionId)
        }
        ctx.paneAgentLaunch?.refuseIfClosed()

        refuseClosedPaneSpawn(deps.store, ctx.args.tabId, ctx.args.leafId)
      },
      sessionId: ctx.effectiveSessionId,
      savedResumePaneKey: ctx.stablePaneKey,
      launchConfig: ctx.effectiveLaunchConfig,
      launchSessionOptions: ctx.launchSessionOptions,
      suppressRefusedLaunch: () => {
        ctx.launchCommand = undefined
        ctx.launchSessionOptions = undefined
        ctx.env = ctx.baseEnv = ctx.spawnEnv = ctx.spawnOptions.env
        ctx.effectiveLaunchConfig = undefined
        ctx.antigravityLaunchAccountId = undefined
        ctx.antigravityLaunchSelectionRevision = undefined
      },
      paneKey: ctx.reservationPaneKey,
      preAllocatedHandle: ctx.preAllocatedHandle,
      replacedPaneOwner: ctx.replacedPaneOwner,
      attachOnlyView: attachOnlyViewOf(ctx.args),
      beforeProviderSpawn: () => {
        if (ctx.paneAgentLaunch) {
          ctx.paneAgentLaunch.dispatched = true
        }
      }
    }),
    drainsExitedStart: true,
    commit: () => commitPtyIpcSpawn(ctx),
    onOutcome: (settled) =>
      endPaneAgentLaunch(
        ctx,
        settled.kind === 'registration-exited'
          ? { exitedDuringStart: true, terminalStartFailure: settled.terminalStartFailure }
          : { started: true, ptyId: ctx.result.id, incarnationId: ctx.result.incarnationId }
      ),
    onError: (error) => endPaneAgentLaunch(ctx, { error }),
    releasePreparation: () => {
      if (ctx.agentTeamsLeaderHandle) {
        deps.runtime?.parts.crew.claudeTeamLeads.releaseLeader(ctx.agentTeamsLeaderHandle)
        ctx.agentTeamsLeaderHandle = null
      }
    },
    releaseHiddenMark: () => {
      if (ctx.preSpawnHiddenMarkId !== null) {
        deps.transitionSpawnHiddenRendererPtyDeliveryState(ctx.preSpawnHiddenMarkId, false)
        ctx.preSpawnHiddenMarkId = null
      }
    },
    adoption: () => ({
      renderer: true,
      validateAttach,
      keepAbsentBinding: keepsAbsentBindingForSwap(ctx)
    }),
    ...(args.replacesPtyId !== undefined
      ? {
          replace: async () => {
            const preparedCodexRestart = await replacePty(ctx, args.replacesPtyId!, validateAttach)
            if (preparedCodexRestart) {
              // This spawn already prepared the home under the replacement reservation.
              ctx.deps = { ...deps, prepareCodexResumeHome: () => preparedCodexRestart.prepared }
            }
            await admit()
          }
        }
      : {})
  })
  if (attachOnlyViewOf(args) || outcome.result.isReattach) {
    validateAttach(outcome.result.id)
  }
  if (ctx.codexResumeLaunch.codexResumeHome?.windowsRestartKeptOldAccount && outcome.result.id) {
    rememberWindowsFallbackLockProvenPty(outcome.result.id)
  }
  return args.agentLaunch === undefined
    ? outcome.result
    : typeof args.agentLaunch === 'object' &&
        args.agentLaunch !== null &&
        'returnLaunchFailure' in args.agentLaunch &&
        args.agentLaunch.returnLaunchFailure === true
      ? requireAcceptedSpawn(outcome)
      : requireAcceptedSpawn(outcome, AGENT_LAUNCH_PANE_REFUSED_CODE)
}
