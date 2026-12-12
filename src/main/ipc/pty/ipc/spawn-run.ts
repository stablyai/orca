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
import {
  prepareWindowsCodexAccountRestart,
  rememberWindowsFallbackLockProvenPty
} from '../host-env/codex-restart-runtime'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PreparedCodexResumeHome } from '../host-env/codex-resume'
import { assemblePtyIpcSpawnCodexEnv } from './spawn-env-codex'
import { replacementAgentAccessRequired } from '../spawn/replacement-agent-access'

async function replacePty(
  ctx: ReturnType<typeof createPtyIpcSpawnState>,
  replacesPtyId: string,
  beforeStop?: (candidateHomes?: readonly string[]) => Promise<void>
): Promise<{ prepared: PreparedCodexResumeHome | null } | null> {
  const { deps, args } = ctx
  const resumesAgent =
    !args.connectionId && normalizeAgentProviderSession(args.resumeProviderSession) !== null
  let accessChecked = false
  const stop = async (candidateHomes?: readonly string[]) => {
    if (beforeStop && !accessChecked) {
      await beforeStop(candidateHomes)
    }
    ctx.paneAgentLaunch?.refuseIfClosed()
    ctx.replacedPaneOwner = await stopReplacedPaneOwner(deps, {
      replacesPtyId,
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
    ...(beforeStop && {
      assertAgentAccess: async (homes?: readonly string[]) => {
        await beforeStop(homes)
        accessChecked = true
      }
    }),
    stop,
    hasStopResult: () => Boolean(ctx.replacedPaneOwner)
  })
}

export async function runPtyIpcSpawn(deps: PtySpawnIpcDeps, request: PtySpawnIpcArgs) {
  const args = { ...request, sessionId: normalizePtySpawnSessionId(request.sessionId) }
  const ctx = createPtyIpcSpawnState(deps, args)
  let launchPlanned = false
  let preparedReplacement = false
  let preparedReplacementCwd: string | undefined
  const plan = async () => {
    ctx.earlyStablePaneOwner = excludeReplacedPaneOwner(
      resolveStablePaneOwner(
        deps.runtime,
        deps.store,
        resolveEarlyPaneKey(ctx.args),
        ctx.args.worktreeId,
        ctx.args.connectionId
      ),
      ctx.replacedPaneOwner ??
        (ctx.args.replacesPtyId ? { ptyId: ctx.args.replacesPtyId, pane: null } : null)
    )
    ctx.earlyWorktreeId = ctx.args.worktreeId
    if (ctx.args.agentLaunch !== undefined) {
      await planPaneAgentLaunch(ctx)
    }
    if (!ctx.earlyStablePaneOwner) {
      ctx.args = await applyAgentLaunchPluginHook(ctx.args, deps.runtime)
    }
  }
  const prepare = async (accessOnly = false) => {
    if (!launchPlanned) {
      await plan()
    }
    await preparePtyIpcSpawnPreflight(ctx, accessOnly)
    await assemblePtyIpcSpawnEnv(ctx)
    await preparePtyIpcQoderCommand(ctx)
    await buildPtyIpcSpawnOptions(ctx, accessOnly)
  }
  const admit = () => {
    triggerPtySpawnPushTargetMaterialization(deps, args)
    return checkPtyIpcLaunchPane(ctx)
  }
  const admission = args.replacesPtyId === undefined ? admit() : undefined
  const outcome = await runPtySpawn({
    state: ctx,
    admission,
    prepare: async () => {
      if (preparedReplacement) {
        preparedReplacement = false
        ctx.cwd = preparedReplacementCwd
        return
      }
      await prepare()
    },
    facts: () => ({
      assertAgentAccess: () =>
        ctx.deps.store?.getSettings().agentAccessPolicy === undefined
          ? undefined
          : ctx.recheckAgentAccess?.(),
      validateDispatch: () => {
        ctx.paneAgentLaunch?.refuseIfClosed()
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          refuseClosedPaneSpawn(deps.store, ctx.args.tabId, ctx.args.leafId)
        }
      },
      sessionId: ctx.effectiveSessionId,
      savedResumePaneKey: ctx.stablePaneKey,
      launchConfig: ctx.effectiveLaunchConfig,
      suppressRefusedLaunch: () => {
        ctx.launchCommand = undefined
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
            const protectedReplacement = replacementAgentAccessRequired(deps.store, ctx.args)
            if (protectedReplacement) {
              await plan()
              launchPlanned = true
            }
            const codexResume =
              protectedReplacement &&
              ctx.args.launchAgent === 'codex' &&
              !ctx.args.connectionId &&
              normalizeAgentProviderSession(ctx.args.resumeProviderSession) !== null
            if (protectedReplacement) {
              const originalDeps = ctx.deps
              if (codexResume) {
                ctx.deps = {
                  ...originalDeps,
                  prepareCodexResumeHome: (args) =>
                    originalDeps.prepareCodexResumeHome({ ...args, accessCheckOnly: true })
                }
              }
              try {
                await prepare(true)
              } finally {
                ctx.deps = originalDeps
              }
              preparedReplacement = true
            }
            const preparedCodexRestart = await replacePty(
              ctx,
              args.replacesPtyId!,
              protectedReplacement
                ? (homes) => ctx.recheckAgentAccess?.(homes) ?? Promise.resolve()
                : undefined
            )
            if (preparedCodexRestart) {
              // This spawn already prepared the home under the replacement reservation.
              ctx.deps = { ...deps, prepareCodexResumeHome: () => preparedCodexRestart.prepared }
            }
            if (codexResume) {
              await assemblePtyIpcSpawnCodexEnv(ctx)
            }
            if (protectedReplacement) {
              await buildPtyIpcSpawnOptions(ctx)
            }
            preparedReplacementCwd = ctx.cwd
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
