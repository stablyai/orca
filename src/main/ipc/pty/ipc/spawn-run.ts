import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import { requireAcceptedSpawn } from '../spawn/spawn-outcome'
import { runPtySpawn, normalizePtySpawnSessionId } from '../spawn/spawn-operation'
import { checkPtyIpcLaunchPane, resolveEarlyPaneKey } from './spawn-begin'
import { stopReplacedPaneOwner } from '../pane/pane-owner-replacement'
import { keepsAbsentBindingForSwap } from './spawn-absent-binding-swap'
import { planPaneAgentLaunch } from './spawn-agent-launch'
import { applyAgentLaunchPluginHook } from '../spawn/spawn-agent-launch-plugin-hook'
import { endPaneAgentLaunch } from './spawn-agent-launch-end'
import { preparePtyIpcSpawnPreflight } from './spawn-preflight'
import { assemblePtyIpcSpawnEnv } from './spawn-env'
import { preparePtyIpcQoderCommand } from './spawn-qoder-command'
import { buildPtyIpcSpawnOptions } from './spawn-options'
import { attachOnlyViewOf } from '../pane/attach-only-view'
import { commitPtyIpcSpawn } from './spawn-commit'
import { createPtyIpcSpawnState } from './spawn-state'
import { triggerPtySpawnPushTargetMaterialization } from './spawn-push-target-materialization'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { refuseClosedPaneSpawn } from './closed-pane-spawn-refusal'
import { resolveStablePaneOwner } from '../pane/stable-owner'
import { excludeReplacedPaneOwner } from '../pane/replaced-pane-owner'
import { admitLocalWorker } from '../../../runtime/orchestration/local-worker-policy'
import { assertPaneStillExists } from '../pane/pane-spawn-operation'
import { readCodexRestartOwner } from '../host-env/codex-restart-runtime'
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE
} from '../host-env/codex-resume'
import { dropAgentResumeArgvFromCommand } from '../../../../shared/agent-launch/startup/agent-resume-argv-drop'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { THREAD_LOCK_NAME } from '../../../codex/history/shared-store/codex-thread-lock-probe-scripts'
import type { PreparedCodexResumeHome } from '../host-env/codex-resume'

const windowsFallbackLockProvenPtyIds = new Set<string>()

function rememberWindowsFallbackLockProvenPty(ptyId: string): void {
  windowsFallbackLockProvenPtyIds.delete(ptyId)
  windowsFallbackLockProvenPtyIds.add(ptyId)
  if (windowsFallbackLockProvenPtyIds.size > 256) {
    const oldest = windowsFallbackLockProvenPtyIds.values().next().value
    if (oldest !== undefined) {
      windowsFallbackLockProvenPtyIds.delete(oldest)
    }
  }
}

async function replacePty(
  ctx: ReturnType<typeof createPtyIpcSpawnState>,
  replacesPtyId: string
): Promise<{ prepared: PreparedCodexResumeHome | null } | null> {
  const { deps, args } = ctx
  let stopStarted = false
  const resumesAgent =
    !args.connectionId && normalizeAgentProviderSession(args.resumeProviderSession) !== null
  const stop = async () => {
    stopStarted = true
    ctx.replacedPaneOwner = await stopReplacedPaneOwner(deps, {
      replacesPtyId,
      paneKey: resolveEarlyPaneKey(args),
      worktreeId: args.worktreeId,
      connectionId: args.connectionId,
      resumesAgent
    })
  }
  if (
    process.platform !== 'win32' ||
    args.launchAgent !== 'codex' ||
    args.connectionId ||
    deps.getSettings?.()?.codexShareHistoryAcrossAccounts === false
  ) {
    await stop()
    return null
  }
  const providerSession = normalizeAgentProviderSession(args.resumeProviderSession)
  if (!providerSession) {
    await stop()
    return null
  }
  const owner = await readCodexRestartOwner(replacesPtyId)
  if (owner.wsl) {
    await stop()
    return null
  }
  if (
    !providerSession.transcriptPath ||
    !THREAD_LOCK_NAME.test(`${providerSession.id}.lock`) ||
    !args.command ||
    dropAgentResumeArgvFromCommand({ command: args.command, agent: 'codex', providerSession })
      .status !== 'dropped'
  ) {
    throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
  }
  const prepared = deps.prepareCodexResumeHome({
    launchAgent: 'codex',
    providerSession,
    target: { runtime: 'host' },
    launchEnv: args.env,
    useSelectedAccount: true,
    accountRestart: {
      ptyId: replacesPtyId,
      homeRoute: owner.record?.homeRoute,
      allowIdlePreStopCheck: windowsFallbackLockProvenPtyIds.has(replacesPtyId),
      stop: async () => {
        if (!owner.isCurrent()) {
          throw new Error('terminal_pane_owner_changed')
        }
        windowsFallbackLockProvenPtyIds.delete(replacesPtyId)
        await stop()
      }
    }
  })
  const fallbackOldSession = (): { prepared: PreparedCodexResumeHome | null } => ({
    prepared: deps.prepareCodexResumeHome({
      launchAgent: 'codex',
      providerSession,
      target: { runtime: 'host' },
      launchEnv: args.env,
      useSelectedAccount: false
    })
  })
  try {
    if (!prepared || (await prepared.preparation)?.outcome !== 'resume' || !ctx.replacedPaneOwner) {
      if (stopStarted) {
        return fallbackOldSession()
      }
      throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
  } catch (error) {
    if (stopStarted) {
      // The old PTY is already stopped: restart the old session instead of stranding a dead pane.
      return fallbackOldSession()
    }
    if (error instanceof Error && error.message === CODEX_WINDOWS_RESTART_UNAVAILABLE) {
      throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
    throw error
  }
  return { prepared }
}

export async function runPtyIpcSpawn(
  deps: PtySpawnIpcDeps,
  request: PtySpawnIpcArgs,
  rendererSignal?: AbortSignal
) {
  const args = { ...request, sessionId: normalizePtySpawnSessionId(request.sessionId) }
  const ctx = createPtyIpcSpawnState(deps, args)
  const admit = () => {
    triggerPtySpawnPushTargetMaterialization(deps, args)
    return checkPtyIpcLaunchPane(ctx)
  }
  const admission = args.replacesPtyId === undefined ? admit() : undefined
  const outcome = await runPtySpawn({
    state: ctx,
    admission,
    prepare: async () => {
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
        ctx.args = await applyAgentLaunchPluginHook(ctx.args, deps.runtime)
      }
      await preparePtyIpcSpawnPreflight(ctx)
      await assemblePtyIpcSpawnEnv(ctx)
      await preparePtyIpcQoderCommand(ctx)
      await buildPtyIpcSpawnOptions(ctx)
    },
    facts: () => ({
      validateDispatch: () => {
        rendererSignal?.throwIfAborted()
        ctx.paneAgentLaunch?.refuseIfClosed()
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          refuseClosedPaneSpawn(deps.store, ctx.args.tabId, ctx.args.leafId)
        }
      },
      waitForSavedResumeMemory: rendererSignal
        ? () =>
            admitLocalWorker(false, rendererSignal, () => {
              refuseClosedPaneSpawn(deps.store, ctx.args.tabId, ctx.args.leafId)
              const { worktreeId, tabId, leafId, connectionId } = ctx.args
              if (ctx.paneSpawnOperation?.mustExist && worktreeId && tabId && leafId) {
                assertPaneStillExists(deps.store, worktreeId, tabId, leafId, connectionId)
              }
            })
        : undefined,
      sessionId: ctx.effectiveSessionId,
      savedResumePaneKey: ctx.stablePaneKey,
      launchConfig: ctx.effectiveLaunchConfig,
      suppressRefusedLaunch: () => {
        ctx.launchCommand = undefined
        ctx.env = ctx.baseEnv = ctx.spawnEnv = ctx.spawnOptions.env
        ctx.effectiveLaunchConfig = undefined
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
          : { started: true }
      ),
    onError: (error) => endPaneAgentLaunch(ctx, { error }),
    releasePreparation: () => {
      if (ctx.agentTeamsLeaderHandle) {
        deps.runtime?.releaseClaudeAgentTeamsLeaderForHandle?.(ctx.agentTeamsLeaderHandle)
        ctx.agentTeamsLeaderHandle = null
      }
    },
    releaseHiddenMark: () => {
      if (ctx.preSpawnHiddenMarkId !== null) {
        deps.transitionSpawnHiddenRendererPtyDeliveryState(ctx.preSpawnHiddenMarkId, false)
      }
    },
    adoption: () => ({ renderer: true, keepAbsentBinding: keepsAbsentBindingForSwap(ctx) }),
    ...(args.replacesPtyId !== undefined
      ? {
          replace: async () => {
            const preparedCodexRestart = await replacePty(ctx, args.replacesPtyId!)
            if (preparedCodexRestart) {
              // This spawn already prepared the home under the replacement reservation.
              ctx.deps = { ...deps, prepareCodexResumeHome: () => preparedCodexRestart.prepared }
            }
            await admit()
          }
        }
      : {})
  })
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
