import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { relayHostLogDigest } from '../../observability/relay-host-log-digest.js'
import { closeRelayWebSocket } from '../relay-websocket-close.js'
import { sendFrame } from './control-frames.js'
import { releaseControlActivity } from './deferred-releases.js'
import type { HostSeats } from './host-seats.js'
import { type HostSession, sessionPlacementLogFields } from './host-session.js'
import {
  cellLogIdentity,
  type HostSessionContext,
  type RelayIdentityKey
} from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'
import type { PendingConnections } from './pending-connections.js'

// Release before telling host to redial or it meets row_busy; 3s covers Asia control+phone serial releases (~1s each, c34/c35), then close anyway.
const DRAIN_RELEASE_BEFORE_CLOSE_MS = 3_000

export type RegionalHostDrainOutcome = 'accepted' | 'already-accepted' | 'host-not-connected'

export type RegionalHostDrain = RelayIdentityKey & {
  attemptId: string
  sourceAssignmentEpoch: number
  graceMs: number
  sourceCellIncarnation?: string
}

function settledTrue(): true {
  return true
}

// Whether `work` settled within `ms`; never rejects, and unref'd so it never holds exit.
async function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const elapsed = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
    timer.unref?.()
  })
  const settled = await Promise.race([work.then(settledTrue, settledTrue), elapsed])
  clearTimeout(timer)
  return settled
}

// Tells hosts to leave this cell, all of them or one for a regional rehome, and closes them.
export class HostDrains {
  private cellDraining = false
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  // Hosts whose drain has been sent. Paced sends land minutes apart, so "this cell is
  // draining" is not the same question as "this host has been told to leave".
  private readonly toldHosts = new Set<string>()

  constructor(
    private readonly context: HostSessionContext,
    private readonly sessions: HostSessions,
    private readonly seats: HostSeats,
    private readonly pendingConnections: PendingConnections
  ) {}

  isCellDraining(): boolean {
    return this.cellDraining
  }

  hasToldHost(relayHostId: string): boolean {
    return this.toldHosts.has(relayHostId)
  }

  drainCell(graceMs: number, options: { paceWindowMs?: number }): void {
    this.cellDraining = true
    // A draining cell admits no booking, so the units they hold go back now.
    this.context.reserveAdmission?.book.clear()
    // Later drain supersedes all earlier paced timers; stale sends would repeat closes and hold exit through a shortened window.
    for (const timer of this.timers) {
      clearTimeout(timer)
    }
    this.timers.clear()
    const paceWindowMs = Math.max(0, Math.trunc(options.paceWindowMs ?? 0))
    const targets = [...this.sessions.all()].filter((session) => session.state !== 'closed')
    // Desktop redials on drain receipt regardless of grace; pace sends to spread reconnect load.
    const step = paceWindowMs > 0 && targets.length > 1 ? paceWindowMs / (targets.length - 1) : 0
    for (const [index, session] of targets.entries()) {
      const delay = Math.round(step * index)
      if (delay === 0) {
        this.tellHost(session, graceMs)
        continue
      }
      this.schedule(delay, () => this.tellHost(session, graceMs))
    }
  }

  drainHost(input: RegionalHostDrain): RegionalHostDrainOutcome {
    const session = this.sessions.get(input)
    if (!session || session.state === 'closed') {
      return 'host-not-connected'
    }
    if (session.assignmentEpoch !== input.sourceAssignmentEpoch) {
      throw new Error('regional_rehome_assignment_epoch_mismatch')
    }
    const { regionalDrain } = session
    if (regionalDrain.attemptId) {
      if (regionalDrain.attemptId !== input.attemptId) {
        throw new Error('regional_rehome_attempt_conflict')
      }
      this.repeatRegionalDrain(session)
      return 'already-accepted'
    }
    session.bumpAuthorityRevision()
    regionalDrain.accept(input.attemptId, this.context.now() + input.graceMs)
    this.repeatRegionalDrain(session)
    regionalDrain.scheduleClose(() => this.closeSession(session), input.graceMs)
    return 'accepted'
  }

  repeatRegionalDrain(session: HostSession): void {
    this.seats.markDrainOnly(session)
    if (!session.socket) {
      return
    }
    sendFrame(session.socket, 'drain', {
      graceMs: session.regionalDrain.remainingMs(this.context.now),
      recovery: 'resolve-director'
    })
  }

  closeSession(session: HostSession, sendDrainFirst = false): void {
    if (session.state === 'closed') {
      return
    }
    const { connections } = session
    this.logForcedClose(session)
    session.stopTimers()
    connections.keepCountsForCloseLog()
    connections.closeSplices(RELAY_CLOSE_CODE.DRAINING, 'relay draining')
    const releases = this.pendingConnections.rejectAll(session, RELAY_CLOSE_CODE.DRAINING)
    connections.clearPending()
    session.close()
    this.sessions.remove(session)
    const controlRelease = releaseControlActivity(this.context, session)
    if (controlRelease) {
      releases.push(controlRelease)
    }
    const socket = session.socket
    if (!socket) {
      return
    }
    const close = (): void => {
      if (sendDrainFirst && socket.readyState === socket.OPEN) {
        sendFrame(socket, 'drain', { graceMs: 0, recovery: 'resolve-director' })
      }
      closeRelayWebSocket(socket, RELAY_CLOSE_CODE.DRAINING, 'resolve configured director')
    }
    if (releases.length === 0) {
      close()
      return
    }
    // Release before close triggers redial; queued splice releases land first too. Bound the wait so stuck releases still close.
    const startedAt = this.context.now()
    void settledWithin(Promise.all(releases), DRAIN_RELEASE_BEFORE_CLOSE_MS).then((settled) => {
      if (!settled) {
        console.warn(
          JSON.stringify({
            event: 'orca_relay_host_drain_release_slow',
            ...cellLogIdentity(this.context),
            relayHostIdDigest: relayHostLogDigest(session.relayHostId),
            waitedMs: this.context.now() - startedAt
          })
        )
      }
      close()
    })
  }

  // A session is only fenced when it is told, not when the drain starts: until its send
  // lands it is an ordinary live host, and its phones have to keep being able to reach it.
  private tellHost(session: HostSession, graceMs: number): void {
    if (session.state === 'closed') {
      return
    }
    session.bumpAuthorityRevision()
    this.seats.markDrainOnly(session)
    this.toldHosts.add(session.relayHostId)
    // With no grace the host is told by the close, after its release, not ahead of it.
    if (graceMs > 0 && session.socket) {
      sendFrame(session.socket, 'drain', { graceMs, recovery: 'resolve-director' })
    }
    this.schedule(graceMs, () => this.closeSession(session, graceMs === 0))
  }

  // Unref'd so a drain in flight never holds the process open past its own work.
  private schedule(delayMs: number, run: () => void): void {
    const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
      this.timers.delete(timer)
      run()
    }, delayMs)
    timer.unref?.()
    this.timers.add(timer)
  }

  private logForcedClose(session: HostSession): void {
    const { attachedCount, spliceCount, pendingCount } = session.connections
    const forcedConnections = attachedCount + pendingCount
    if (forcedConnections === 0) {
      return
    }
    console.warn(
      JSON.stringify({
        event: 'orca_relay_host_drain_forced_close',
        ...cellLogIdentity(this.context),
        ...sessionPlacementLogFields(session),
        relayHostIdDigest: relayHostLogDigest(session.relayHostId),
        reason: this.cellDraining ? 'emergency' : 'regional-deadline',
        forcedConnections,
        splices: spliceCount,
        pending: pendingCount
      })
    )
  }
}
