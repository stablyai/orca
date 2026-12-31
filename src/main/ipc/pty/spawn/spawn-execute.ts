import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { noteTerminalRuntimeReleaseUser } from '../../../node-runtime/managed-runtime-release-users'
import { ptyIncarnationById } from '../../../providers/pty/ownership-state'
import { ensureWslHookRelayForReattach } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-reattach'
import {
  agentSessionOwners,
  assertSpawnReplyWasLive,
  assertSpawnRegistrationAllowed,
  reconcileAgentSessionOwnerListings
} from '../pane/agent-session-owners'
import { resolveStablePaneOwner } from '../pane/stable-owner'
import { PaneOwnerContentionError } from '../../../providers/pty/pane-owner-contention-error'
import { assertPaneStillExists, excludeAbsentOwnerReplay } from '../pane/pane-spawn-operation'
import { isRegisteredAgentSessionOwnerLive } from '../provider/liveness'
import type { AgentSessionClaimedSpawnResult } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  resumeSpawnRefusal,
  SavedResumeFreshRefusal,
  suppressSavedResumeLaunch,
  type ResumeSpawnRefusal
} from '../../../pty/host-env/saved-resume-admission'
import { cancelRegistration, failPtySpawnExecute } from './spawn-execute-failure'
import { providerSnapshotLead } from '../../../runtime/terminal/output/provider-sequence-reconciliation'
import { matchEarlyAttachOutput } from './early-attach-output'
import type { PtySpawnOperationState, PtySpawnExecutionFacts } from './spawn-operation-state'
import { excludeReplacedPaneOwner } from '../pane/replaced-pane-owner'
import { attachViewWithoutOwner } from '../../../pty/delivery/attach-only-view'
import {
  LocalPtyHostShuttingDownError,
  LocalPtyProviderChangedError
} from '../provider/local-startup-promises'
import { getLocalPtyProvider } from '../../../providers/pty/registry'
import { settledDaemonRestart } from '../../../daemon/providers/lifecycle/daemon-restart-state'
import { isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import { assertNoMoveMetPtyStart } from '../../../pty/host-env/spawn-cwd'
import { spawnWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { CheckoutIdentityChangedError } from '../../../runtime/orchestration/workers/checkout-identity'
import { assertExpectedCheckoutMeta } from '../../../runtime/terminal/stop/project-terminal-spawn-admission'
import { isWslTerminalSpawn } from '../../../pty/host-env/wsl-terminal-spawn'
import { noteLocalWslTerminalSpawn } from './spawn-wsl-distro-notes'
import { forwardLaunchEnvToWsl } from '../../../pty/host-env/terminal-project-env'
import { spawnAdmittedStart } from './spawn-admitted-start'

export async function executePtySpawn(
  ctx: PtySpawnOperationState,
  facts: PtySpawnExecutionFacts,
  chooseFresh: (inherited?: ResumeSpawnRefusal) => Promise<void>
): Promise<void> {
  const args = ctx.args
  let awaitingAnotherStart = false
  // A terminal start proves its distro started only if it began after any stop of it.
  const spawnStartedAt = performance.now()
  try {
    if (facts.preAllocatedHandle) {
      ctx.deps.trustedTerminalHandleEnv.add(facts.preAllocatedHandle)
    }
    const stablePaneOwnerCandidate = ctx.preAdoptedStablePane
      ? ctx.preAdoptedStablePane.owner
      : args.agentSessionEnsure
        ? null
        : excludeAbsentOwnerReplay(
            excludeReplacedPaneOwner(
              resolveStablePaneOwner(
                ctx.deps.runtime,
                ctx.deps.store,
                facts.paneKey,
                args.worktreeId,
                args.connectionId
              ),
              facts.replacedPaneOwner ?? null
            ),
            ctx.paneSpawnOperation?.absentOwner
          )
    if (stablePaneOwnerCandidate) {
      throw new PaneOwnerContentionError()
    }
    const expectedPtyId = ctx.effectiveSessionAppId ?? facts.sessionId
    if (expectedPtyId) {
      ctx.pendingRegistrationClaim =
        ctx.deps.runtime?.parts.registry.beginPtyRegistration(expectedPtyId)
      ctx.pendingRegistrationPtyId = expectedPtyId
    }
    if (ctx.isDaemonHostSpawn && expectedPtyId) {
      ctx.preparedProvisionalExecutionContext =
        ctx.deps.runtime?.parts.ptyHost.ptyExecutionContexts.prepare(
          expectedPtyId,
          ctx.expectedWslDistro,
          {
            resetIncarnation: ctx.ownsNewIncarnation && !stablePaneOwnerCandidate,
            preserveExisting: !ctx.ownsNewIncarnation || Boolean(stablePaneOwnerCandidate)
          }
        ) ?? false
    }
    const sequenceBeforeProviderSpawn = expectedPtyId
      ? (ctx.deps.runtime?.parts.output.getPtyOutputSequence(expectedPtyId) ?? 0)
      : 0
    ctx.spawnTiming?.mark('options')
    const validateDispatch = (): void => {
      facts.validateDispatch?.()
      if (ctx.paneSpawnOperation?.mustExist && args.worktreeId && args.tabId && args.leafId) {
        assertPaneStillExists(
          ctx.deps.store,
          args.worktreeId,
          args.tabId,
          args.leafId,
          args.connectionId
        )
      }

      if (args.signal?.aborted) {
        throw new Error('client_disconnected')
      }
      if (!args.connectionId && isHostStoppingOrShuttingDown()) {
        throw new LocalPtyHostShuttingDownError()
      }
      // Reject and replan if daemon restart began or swapped out any captured local provider while preflight yielded.
      if (
        !args.connectionId &&
        (settledDaemonRestart() || ctx.provider !== getLocalPtyProvider())
      ) {
        throw new LocalPtyProviderChangedError()
      }
      if (!facts.attachOnlyView && ctx.spawnOptions.attachOnly !== true) {
        assertNoMoveMetPtyStart(ctx.deps.store, args, ctx.startAdmission)
        ctx.validateCodexResumeDispatch?.()
      }
      if (args.expectedCheckout) {
        const checkoutTarget = spawnWorktreeTarget(
          args.worktreeId && physicalWorkspaceOf(args.worktreeId),
          args.connectionId
        )
        const pinnedInstanceId =
          args.expectedCheckout.recordedInstanceId ?? ctx.confirmedCheckoutInstanceId
        if (!pinnedInstanceId) {
          throw new CheckoutIdentityChangedError()
        }
        assertExpectedCheckoutMeta(ctx.deps.store, checkoutTarget, {
          ...args.expectedCheckout,
          recordedInstanceId: pinnedInstanceId
        })
      }
      facts.beforeProviderSpawn?.()
      ctx.applyTeamRules?.(ctx.spawnOptions)
      if (
        !facts.attachOnlyView &&
        ctx.spawnOptions.attachOnly !== true &&
        process.platform === 'win32' &&
        !args.connectionId &&
        args.env &&
        ctx.spawnOptions.env &&
        (Boolean(ctx.expectedWslDistro) ||
          isWslTerminalSpawn(ctx.spawnOptions.shellOverride, ctx.spawnOptions.cwd))
      ) {
        forwardLaunchEnvToWsl(args.env, ctx.spawnOptions.env, {
          agent: args.launchAgent,
          agentEnv: args.launchConfig?.agentEnv
        })
      }
      ctx.providerReached = true
    }
    if (args.agentSessionEnsure && !ctx.preAdoptedStablePane) {
      // Claims can outlive this controller; import authoritative owner listings before deciding absence.
      await reconcileAgentSessionOwnerListings()
      const recoveredOwner = agentSessionOwners.find(args.agentSessionEnsure.claim)
      if (recoveredOwner && ctx.pendingRegistrationPtyId !== recoveredOwner.ptyId) {
        cancelRegistration(ctx)
        ctx.pendingRegistrationClaim = ctx.deps.runtime?.parts.registry.beginPtyRegistration(
          recoveredOwner.ptyId,
          ptyIncarnationById.get(recoveredOwner.ptyId)
        )
        ctx.pendingRegistrationPtyId = recoveredOwner.ptyId
      }
      let providerResult: PtySpawnResult | null = null
      let ensured: AgentSessionClaimedSpawnResult | undefined
      try {
        ensured = await agentSessionOwners.ensure({
          claim: args.agentSessionEnsure.claim,
          surface: args.agentSessionEnsure.surface,
          spawn: async () => {
            await chooseFresh()
            const refusal = resumeSpawnRefusal(ctx.resumeAdmission)
            if (refusal) {
              throw new SavedResumeFreshRefusal(refusal)
            }
            validateDispatch()
            providerResult = await spawnAdmittedStart(ctx)
            ctx.rejectedRegistrationCandidate = providerResult
            // Lower-owner success proves physical commit even when registration observes an early exit.
            facts.reportPtySpawnCommitted?.()
            assertSpawnReplyWasLive(providerResult)
            assertSpawnRegistrationAllowed(ctx.deps.runtime?.parts.registry, providerResult)
            if (providerResult.incarnationId) {
              // In-process providers cannot list controller claims; record exact incarnation before ownership promotion.
              ptyIncarnationById.set(providerResult.id, providerResult.incarnationId)
            }
            const providerEnsure = providerResult.agentSessionEnsure
            return {
              ptyId: providerResult.id,
              ...(providerEnsure
                ? {
                    owner: providerEnsure.owner,
                    disposition: providerEnsure.disposition
                  }
                : {})
            }
          },
          isLive: isRegisteredAgentSessionOwnerLive,
          onJoin: () => {
            awaitingAnotherStart = true
          }
        })
      } catch (error) {
        if (!(error instanceof SavedResumeFreshRefusal)) {
          throw error
        }
        // The claim has unwound; the refused shell must never become its agent owner.
        suppressSavedResumeLaunch(args, ctx.spawnOptions)
        await chooseFresh(error.admission)
        ctx.validateCodexResumeDispatch = undefined
        facts.suppressRefusedLaunch?.()
        delete args.agentSessionEnsure
        delete ctx.spawnOptions.agentSessionEnsure
        validateDispatch()
        providerResult = await spawnAdmittedStart(ctx)
        facts.reportPtySpawnCommitted?.()
        ctx.stablePaneOwner = null
      }
      awaitingAnotherStart = false
      if (providerResult) {
        ctx.result = providerResult
      } else if (ensured) {
        ctx.result = {
          id: ensured.owner.ptyId,
          isReattach: true,
          incarnationId: ptyIncarnationById.get(ensured.owner.ptyId)
        }
      } else {
        throw new Error('agent_session_owner_missing')
      }
      if (ensured) {
        ctx.result.agentSessionEnsure = ensured
      }
    } else {
      if (!facts.attachOnlyView) {
        await chooseFresh()
      }
      validateDispatch()
      ctx.providerSpawnRequested = true
      ctx.result = facts.attachOnlyView
        ? await attachViewWithoutOwner(ctx.provider, ctx.spawnOptions)
        : await spawnAdmittedStart(ctx)
      facts.reportPtySpawnCommitted?.()
      ctx.stablePaneOwner = null
      ctx.rejectedRegistrationCandidate = ctx.result
    }
    if (ctx.result.isReattach || ctx.result.agentSessionEnsure?.disposition === 'adopted') {
      ctx.result.isReattach = true
      ctx.resumeAdmission = null
      Object.assign(
        ctx.result,
        ctx.deps.runtime?.parts.launches.getTerminalLaunchResult(ctx.result.id)
      )
    }
    // Hosts that record their own shells say so; a daemon kept from an older build doesn't.
    if (!ctx.result.isReattach && !ctx.result.releaseUsersRecorded) {
      noteTerminalRuntimeReleaseUser(
        ctx.spawnOptions.env,
        [ctx.spawnOptions.shellOverride, ...(ctx.spawnOptions.terminalShellArgs ?? [])],
        ctx.result.pid
      )
    }
    ctx.rejectedRegistrationCandidate ??= ctx.result
    if (ctx.pendingRegistrationPtyId !== ctx.result.id) {
      if (ctx.pendingRegistrationPtyId) {
        ctx.deps.runtime?.parts.registry.cancelPendingPtyRegistration(
          ctx.pendingRegistrationPtyId,
          undefined,
          ctx.pendingRegistrationClaim
        )
      }
      ctx.pendingRegistrationClaim = ctx.deps.runtime?.parts.registry.beginPtyRegistration(
        ctx.result.id,
        ctx.result.incarnationId
      )
      ctx.pendingRegistrationPtyId = ctx.result.id
    }
    assertSpawnReplyWasLive(ctx.result)
    // Admit registration before mutating sequence/context or publishing durable state.
    if (
      ctx.pendingRegistrationClaim &&
      !ctx.deps.runtime?.parts.ptyHost.ptyRegistrationClaims.narrow(
        ctx.result.id,
        ctx.pendingRegistrationClaim,
        ctx.result.incarnationId
      )
    ) {
      throw new PaneOwnerContentionError()
    }
    assertSpawnRegistrationAllowed(ctx.deps.runtime?.parts.registry, ctx.result)
    if (ctx.result.providerSequence) {
      const runtimeSequenceBeforeReconcile =
        ctx.deps.runtime?.parts.output.getPtyOutputSequence(ctx.result.id) ?? 0
      const continuedSnapshotSeq = ctx.deps.runtime?.parts.screens.resolveProviderSnapshotSequence(
        ctx.result.id,
        ctx.result.providerSequence,
        sequenceBeforeProviderSpawn
      )
      // Keyboard flags require the snapshot boundary translated into the renderer sequence domain.
      const translatedSnapshotSeq =
        ctx.deps.runtime?.parts.screens.synchronizePtyOutputSequenceFromProvider(
          ctx.result.id,
          ctx.result.providerSequence,
          sequenceBeforeProviderSpawn
        ) ?? null
      ctx.provedSnapshotSeq =
        continuedSnapshotSeq ??
        (runtimeSequenceBeforeReconcile <= sequenceBeforeProviderSpawn &&
        typeof ctx.result.snapshotKittyKeyboardFlags === 'number' &&
        translatedSnapshotSeq !== null
          ? translatedSnapshotSeq + providerSnapshotLead(ctx.result.providerSequence)
          : undefined)
      ctx.earlyOutput = matchEarlyAttachOutput(ctx.result, {
        beforeSpawn: sequenceBeforeProviderSpawn,
        beforeMatch: runtimeSequenceBeforeReconcile,
        matched: translatedSnapshotSeq ?? undefined
      })
    }
    ensureWslHookRelayForReattach(ctx.result)
    const spawnedWslDistro =
      ctx.result.wslDistro === undefined ? ctx.expectedWslDistro : ctx.result.wslDistro
    noteLocalWslTerminalSpawn({
      ptyId: ctx.result.id,
      wslDistro: spawnedWslDistro,
      reattach: ctx.result.isReattach === true || ctx.spawnOptions.attachOnly === true,
      spawnStartedAt,
      connectionId: args.connectionId,
      shellOverride: ctx.spawnOptions.shellOverride,
      cwd: ctx.spawnOptions.cwd
    })
    ctx.deps.runtime?.parts.ptyHost.ptyExecutionContexts.prepare(ctx.result.id, spawnedWslDistro)
    ctx.spawnTiming?.mark('provider_spawn')
  } catch (err) {
    throw failPtySpawnExecute(ctx, err, {
      sessionId: facts.sessionId,
      ownsNewSession: ctx.ownsNewIncarnation,
      telemetry: args.telemetry,
      joinedAnotherStart: awaitingAnotherStart
    })
  } finally {
    if (facts.preAllocatedHandle) {
      ctx.deps.trustedTerminalHandleEnv.delete(facts.preAllocatedHandle)
    }
  }
}
