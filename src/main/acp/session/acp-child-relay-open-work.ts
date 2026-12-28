import type {
  AgentSessionIdleConfirmation,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  AcpCliFreshnessTracker,
  type AcpCliUpdateSubscription
} from '../launch/acp-launched-cli-freshness'
import { ACP_UNKNOWN_WORK, acpRelayOpenWork } from '../process/acp-relay-work-markers'
import type { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { isAcpReadySession, type AcpStructuredChild } from './children/acp-structured-child'

export function ompHasUnknownBackgroundWork(
  session: Pick<AcpStructuredChild, 'spec' | 'connection' | 'lane'>
): boolean {
  const kept = session.connection.kept
  return (
    session.spec.agent === 'omp' &&
    ((session.lane?.translator.idleWork.size ?? 0) > 0 || kept?.openWorkUntracked === true)
  )
}

/**
 * The open work a detached agent's idle stop counts. OMP's background jobs/services and Droid's
 * subagents can outlive their closed calls with no line the daemon reads: OMP detaches untracked
 * (`null`, bounded by the detached cap) while mid-turn or carrying unknown work, and Droid carries
 * its subagent marker as work nothing ends. A turn the agent began itself has no end the daemon
 * reads, so its running calls count, each until its final status, as the open app keeps them
 * running past the turn's quiet end.
 */
export function acpChildRelayOpenWork(
  session: AcpStructuredChild | undefined,
  now = Date.now()
): Record<string, string[][]> | null {
  const translator = session?.lane?.translator
  if (!session || !translator) {
    return null
  }
  const midTurn = session.turns?.running !== false || session.lane?.openTurnId !== null
  if (session.spec.agent === 'omp' && (midTurn || ompHasUnknownBackgroundWork(session))) {
    return null
  }
  const wakePinned = new Set(translator.backgroundTasks.wakePinnedIds)
  const boundSynthetic = session.spec?.dialect?.wakeSettlesBackgroundTasks === true
  const work = acpRelayOpenWork({
    tasks: [
      ...translator.backgroundTasks.runningIds.filter(
        (id) =>
          !wakePinned.has(id) &&
          (!boundSynthetic ||
            !translator.isSyntheticBackgroundTask(id) ||
            translator.ownership.tools.backgrounded.isSyntheticIdleHoldActive(id, now))
      ),
      ...(translator.agentTurnCalls()?.ids() ?? [])
    ],
    wakeTasks: [...wakePinned],
    subagents: translator.subagents.openIds
  })
  const droidUnknown =
    session.spec.agent === 'droid' &&
    (midTurn ||
      translator.subagents.anyStarted ||
      (session.connection.kept?.openWork(ACP_UNKNOWN_WORK).length ?? 0) > 0)
  return droidUnknown ? { ...work, [ACP_UNKNOWN_WORK]: [['subagent']] } : work
}

/** Background work kept out of live child work (unverifiable error leftovers or live child calls). */
export function acpHasHiddenBackgroundWork(
  translator: AcpTimelineTranslator | undefined,
  now = Date.now()
): boolean {
  return (
    translator?.ownership.tools.backgrounded.hasUnverified(now) === true ||
    translator?.children.hasActiveCalls() === true
  )
}

/** See `StructuredAgentSessionAdapter.confirmIdle`. */
export function acpChildConfirmIdle(
  session: AcpStructuredChild | undefined,
  now = Date.now()
): Promise<AgentSessionIdleConfirmation> | undefined {
  if (
    !session ||
    session.ended ||
    session.journalClosed !== null ||
    session.connection.exited ||
    session.connection.closed
  ) {
    return undefined
  }
  // OMP background jobs/services can outlive their turn without sending ACP completion frames.
  if (ompHasUnknownBackgroundWork(session)) {
    return Promise.resolve('unknown')
  }
  // A call that outran its turn is hidden from child work, but stopping the agent can end it.
  const translator = session.lane?.translator
  const boundSynthetic = session.spec?.dialect?.wakeSettlesBackgroundTasks === true
  if (
    translator?.backgroundTasks.runningIds.some(
      (id) =>
        translator.isSyntheticBackgroundTask(id) &&
        (!boundSynthetic ||
          translator.ownership.tools.backgrounded.isSyntheticIdleHoldActive(id, now))
    ) ||
    translator?.children.hasActiveCalls() ||
    translator?.agentTurnCalls()?.running
  ) {
    return Promise.resolve('busy')
  }
  // Unverifiable calls from a failed turn, and work whose end the agent never reports, hold
  // eviction without resetting idle activity.
  return translator?.ownership.tools.backgrounded.hasUnverified(now) ||
    translator?.idleWork.holdsUnreported(now)
    ? Promise.resolve('unknown')
    : undefined
}

/** Settle wake-pinned tasks whose process exited or bounded hold elapsed while idle (no active turn). */
export function acpChildReconcileStaleWork(
  session: AcpStructuredChild | undefined,
  now = Date.now()
): boolean {
  const lane = session && !session.ended && session.journalClosed === null ? session.lane : null
  if (!lane || session?.turns?.running !== false || lane.openTurnId !== null) {
    return false
  }
  const expired = lane.translator.backgroundTasks.expireWakePinned(
    now,
    lane.translator.providerSessionId
  )
  if (expired.length === 0) {
    return false
  }
  lane.apply(expired)
  return true
}

/** See `StructuredAgentSessionAdapter.keptLaunchOutgrown`; only a ready chat's kept agent answers. */
export async function acpChildKeptLaunchOutgrown(
  session: AcpStructuredChild | undefined,
  toolsOutdated: boolean,
  owesWork: () => Promise<boolean>,
  backgroundCompaction?: () => boolean
): Promise<boolean | 'pending' | undefined> {
  const kept = isAcpReadySession(session) ? session.connection.kept : null
  // OMP background work is invisible once its turn ends, so no tools refresh ends a kept agent
  // while unconfirmed background work may still be running.
  if (session && ompHasUnknownBackgroundWork(session)) {
    return kept ? false : undefined
  }
  // A kept agent waits for its replay only when a tools refresh could follow (one owing a fresh
  // agent, or the host's tools changed since launch) and it owes no work that would keep it.
  if (kept && (kept.freshOwed || toolsOutdated)) {
    if (await owesWork()) {
      return false
    }
    await kept.replaySettled()
    if (session && ompHasUnknownBackgroundWork(session)) {
      return false
    }
  }
  if (kept?.launchOutgrown !== undefined) {
    return kept.launchOutgrown
  }
  if (
    isAcpReadySession(session) &&
    !session.ended &&
    session.backgroundCompactionApplied !== undefined &&
    backgroundCompaction !== undefined &&
    session.backgroundCompactionApplied !== backgroundCompaction()
  ) {
    return !(await owesWork())
  }
  return undefined
}

/** Account key a running ACP child should match: forces a replacement once its login has been
 *  retired/invalidated, except while a stuck switch (`current() !== null && target() === null`)
 *  holds Google-account chats on their working child. */
export function acpChildLaunchAccountKey(
  session: AcpStructuredChild | undefined,
  launchAccount?: { target(): string | null; current?(): string | null }
): string | null {
  const target = launchAccount?.target() ?? null
  const stuck = target === null && (launchAccount?.current?.() ?? null) !== null
  if (
    !stuck &&
    isAcpReadySession(session) &&
    (session.connection.sharedServerLoginInvalidated || session.loginInvalidated)
  ) {
    return `${target ?? ''}\0retired`
  }
  return target
}

/** Whether a running ACP child's auth config was retired (applies even when account target is null). */
export function acpChildAuthRetired(session: AcpStructuredChild | undefined): boolean {
  return (
    isAcpReadySession(session) &&
    (session.connection.sharedServerAuthRetired === true || session.authRetired === true)
  )
}

export function acpCliUpgradeRestart(
  sessions: ReadonlyMap<string, AcpStructuredChild>,
  tracker: AcpCliFreshnessTracker,
  now: () => number
): NonNullable<StructuredAgentSessionAdapter['requiresCliUpgradeRestart']> {
  return async (sessionId, fence, owesWork) => {
    const current = (): AcpStructuredChild | undefined => {
      const session = sessions.get(sessionId)
      return session && !session.ended && session.journalClosed === null && session.fence === fence
        ? session
        : undefined
    }
    const session = current()
    if (!session?.launchedCli || !(await tracker.isOutdated(session.launchedCli))) {
      return false
    }
    const idleNow = (): boolean | Promise<boolean> => {
      const confirmation = acpChildConfirmIdle(session, now())
      return confirmation === undefined ? true : confirmation.then((verdict) => verdict === 'idle')
    }
    const initialIdle = idleNow()
    if (
      current() !== session ||
      !(initialIdle === true ? true : await initialIdle) ||
      (await owesWork())
    ) {
      return false
    }
    if (current() !== session) {
      return false
    }
    const finalIdle = idleNow()
    if (finalIdle === true) {
      return true
    }
    return (
      (await finalIdle) &&
      current() === session &&
      !(await owesWork()) &&
      current() === session &&
      idleNow() === true
    )
  }
}

export function createAcpCliFreshnessHooks(
  deps: {
    spec: Pick<AcpStructuredChild['spec'], 'agent' | 'restartOnCliUpgrade'>
    logger?: StructuredAgentSessionLogger
    cliFreshnessTracker?: AcpCliFreshnessTracker
    subscribeCliUpdates?: AcpCliUpdateSubscription
  },
  sessions: ReadonlyMap<string, AcpStructuredChild>,
  now: () => number
) {
  if (!deps.spec.restartOnCliUpgrade) {
    return undefined
  }
  const tracker =
    deps.cliFreshnessTracker ??
    new AcpCliFreshnessTracker(deps.spec.agent, {
      now,
      logger: deps.logger,
      subscribeUpdates: deps.subscribeCliUpdates
    })
  return {
    tracker,
    requiresCliUpgradeRestart: acpCliUpgradeRestart(sessions, tracker, now),
    dispose: () => tracker.dispose()
  }
}
