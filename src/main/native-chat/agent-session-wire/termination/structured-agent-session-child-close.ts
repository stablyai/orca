// Keep close state on the exact child. Callers join adapter-bounded attempts and retry unproven exits;
// root-exit proof reaches the single exit handler, including late adapter reports.

import type { AgentSessionCloseObserver } from '../providers/structured-agent-session-adapter-stop'
import {
  refuse,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentSessionLifetimeContext } from './structured-agent-session-host-lifetime'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import { stopAgentSessionProviderRoot } from './structured-agent-session-provider-exit-proof'
import { releaseStoredStructuredAgentSessionOwnerAfterExit } from '../host/structured-agent-session-lease-release'
import { isSurfaceReleasableAgentSessionRecord } from '../../../runtime/agent-session/ownership/agent-session-surface-release-transition'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'
import {
  isProvenDeadProbe,
  agentSessionLeaseOwnerVerdict
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'

/** A writer without exit or delivered-kill evidence remains unverifiable. */
export type StructuredAgentSessionChildCloseVerdict = 'exited' | 'unverifiable'

export async function joinStructuredAgentSessionChildClose(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  child: StructuredAgentSessionProviderChild,
  observeClose?: AgentSessionCloseObserver
): Promise<StructuredAgentSessionChildCloseVerdict> {
  // Capture startup state before provider release loses that evidence.
  const unanswered = child.phase === 'starting'
  const closed = await closeProviderRoot(context, sessionId, child, observeClose)
  if (!closed) {
    return 'unverifiable'
  }
  if (closed === 'kill-delivered') {
    observeClose?.({ deathEvidenceKind: closed })
  }
  await endClosedStructuredAgentSessionChild(context, sessionId, child, unanswered, closed)
  return 'exited'
}

async function endClosedStructuredAgentSessionChild(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  child: StructuredAgentSessionProviderChild,
  unanswered: boolean,
  closed: boolean | 'kill-delivered'
): Promise<void> {
  await context.endExitedChild(sessionId, child, {
    expected: true,
    ...(closed === 'kill-delivered' ? { deathEvidenceKind: closed } : {}),
    reason: 'closed by Orca',
    ...(unanswered ? { startupUnanswered: true } : {})
  })
  context.restartWitness?.stopped(sessionId)
}

export function previousExitUnverifiableRefusal(): AgentSessionWireRefusal {
  return refuse(
    'agent_session_ownership_unknown',
    { reason: 'previousExitUnverifiable', ownerVerdict: 'unverifiable' },
    "Orca could not prove this chat's previous agent process exited."
  )
}

/** Closing children take no input; join close before provider work, refusing unproven exit.
 * Background starts wait outside serialization and finalize only the same child under it. */
export async function joinClosingStructuredAgentSessionChild(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  lock?: StructuredAgentSessionAttachLock
): Promise<{ ok: true } | { ok: false; refusal: AgentSessionWireRefusal }> {
  const child = context.sessions.get(sessionId)?.child
  if (!child?.close) {
    return { ok: true }
  }
  const record = context.deps.store.getRecord(sessionId)
  const knownDead =
    record &&
    !record.lease.unreconciled &&
    agentSessionLeaseOwnerVerdict(record.lease) === 'exited' &&
    record.lease.deathEvidence?.ownerFence === child.fence
  if (
    lock &&
    record?.provider === 'codex' &&
    context.deps.isBotHome?.(record.location.workspaceId) === true &&
    (knownDead || record.lease.runtimeFence === child.fence)
  ) {
    const probe = knownDead
      ? null
      : await lock.wait(
          context.deps.probeOwner?.(record) ??
            Promise.resolve({ outcome: 'indeterminate' as const, reason: 'No owner probe' })
        )
    if (knownDead || (probe && isProvenDeadProbe(probe))) {
      await lock.commit(async () => {
        if (
          context.sessions.get(sessionId)?.child !== child ||
          context.deps.store.getRecord(sessionId)?.lease !== record.lease
        ) {
          throw new Error('agent_session_checkpoint_stale')
        }
        if (probe) {
          await context.deps.store.evictProvenDeadOwner({
            sessionId,
            expectedFence: child.fence,
            probe,
            now: context.now()
          })
        }
        await endClosedStructuredAgentSessionChild(
          context,
          sessionId,
          child,
          child.phase === 'starting',
          true
        )
      })
      return { ok: true }
    }
  }
  const unanswered = child.phase === 'starting'
  const closing = closeProviderRoot(context, sessionId, child)
  const closed = await (lock ? lock.wait(closing) : closing)
  if (closed) {
    const end = () =>
      endClosedStructuredAgentSessionChild(context, sessionId, child, unanswered, closed)
    await (lock
      ? lock.commit(async () => {
          if (context.sessions.get(sessionId)?.child === child) {
            await end()
          }
        })
      : end())
    return { ok: true }
  }
  // This refusal is the only visible trace outside Stop’s own failure path.
  context.deps.logger.warn("the agent's process did not exit after Orca stopped and killed it", {
    scope: 'provider-close-unproven',
    sessionId
  })
  return { ok: false, refusal: previousExitUnverifiableRefusal() }
}

function closeProviderRoot(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  child: StructuredAgentSessionProviderChild,
  observeClose?: AgentSessionCloseObserver
): Promise<boolean | 'kill-delivered'> {
  const { adapter, logger } = context.deps
  // Missing close means no owned process; implemented closes must prove exit.
  if (!adapter.disposeSession && !adapter.closeSession) {
    return Promise.resolve(true)
  }
  context.deps.store.requireWritableRecord(sessionId)
  return stopAgentSessionProviderRoot(
    async () => {
      const close = adapter.disposeSession ?? adapter.closeSession
      // The clear's divider waits on this stop, so the old agent gets only a brief grace.
      const closing =
        child.close?.cause === 'context-clear'
          ? close?.call(adapter, sessionId, observeClose, { grace: 'brief' })
          : close?.call(adapter, sessionId, observeClose)
      return (await closing) === true
    },
    // Proven exit stands; descendant/follow-up failures are log-only.
    (error) =>
      logger.warn("the agent's process exited, but its close did not finish cleanly", {
        scope: 'provider-close-after-exit',
        sessionId,
        error
      })
  ).catch((error: unknown) => {
    logger.warn("closing the agent's process did not prove it exited", {
      scope: 'provider-close',
      sessionId,
      error
    })
    return false
  })
}

/** Retain the handle while its first-hand exit proof is needed to release the matching lease. */
export function structuredAgentSessionEndedChildHoldsLease(
  context: Pick<StructuredAgentSessionLifetimeContext, 'deps' | 'sessions'>,
  sessionId: string
): boolean {
  const ended = context.sessions.get(sessionId)?.lastEndedChild
  const record = context.deps.store.getRecord(sessionId)
  return (
    ended?.rootGone === true &&
    record !== null &&
    isSurfaceReleasableAgentSessionRecord(record) &&
    record.lease.runtimeFence === ended.fence
  )
}

/** Retry durable release from retained exit proof; report failures and return whether the lease still matches. */
export async function releaseLeaseOfEndedStructuredAgentSessionChild(
  context: Pick<StructuredAgentSessionLifetimeContext, 'deps' | 'sessions' | 'now'>,
  sessionId: string
): Promise<boolean> {
  const session = context.sessions.get(sessionId)
  const ended = session?.lastEndedChild
  if (!session || !ended || !structuredAgentSessionEndedChildHoldsLease(context, sessionId)) {
    return false
  }
  await releaseStoredStructuredAgentSessionOwnerAfterExit({
    store: context.deps.store,
    sessionId,
    expectedFence: ended.fence,
    now: context.now(),
    ...(ended.cause === 'exit' && !ended.duringStartup
      ? { unexpectedExitJournal: session.journal }
      : {}),
    ...(ended.deathEvidenceKind ? { deathEvidenceKind: ended.deathEvidenceKind } : {}),
    ...(ended.reason ? { exitReason: ended.reason } : {})
  }).catch((error: unknown) =>
    context.deps.logger.warn("releasing an exited agent's lease failed", {
      scope: 'ended-child-lease-release',
      sessionId,
      error
    })
  )
  return structuredAgentSessionEndedChildHoldsLease(context, sessionId)
}
