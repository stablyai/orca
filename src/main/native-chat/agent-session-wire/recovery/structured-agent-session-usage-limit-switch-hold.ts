import {
  switchFreeIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitContinueAttempt } from './structured-agent-session-usage-limit-disposition'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { AutomaticSwitchProvider } from '../../../providers/accounts/automatic-switch-adapter'
import type { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

type OpenChatStore = Parameters<typeof isUsageLimitChatOpen>[0]

/** waiting: the sweep has not answered; switched: another account took the cut, its continuation
 *  not yet admitted; done: settled, delivered as without switching. Nothing records how it settled. */
type SwitchHold = {
  turnItemId: string
  /** The turn's request id as the completion feed reads it, from the publish that saw the cut. */
  requestId?: string
  state: 'waiting' | 'switched' | 'done'
  /** The failure mail; false when its chat closed since, so it is read again from the journal. */
  parked?: () => boolean
  /** The completion event the end owes. */
  parkedEnd?: () => void
  /** A cut from before this process whose failure was forwarded again (a quit may have held it). */
  replayed?: true
}

/** What one sweep pass did for a held chat: `apply` moved its cut, or skipped its busy provider. */
export type SwitchPassResult = ReadonlyMap<string, 'switched' | 'busy'>

export type SwitchHoldDeps = {
  /** Sync, no I/O: switching may take this failed cut over. */
  eligible: (id: string, cut: HostUsageLimitCut) => boolean
  /** The cut's chat now launches on an account with quota, and its continuation is due. */
  continuing: (id: string, cut: HostUsageLimitCut) => boolean
  /** Republishes the chat's status and turn end once its hold settled. */
  reobserve: (id: string) => void
  /** Forwards a turn's failure again from its journal; its readers drop one already delivered. */
  replay?: (id: string, turnItemId: string) => Promise<void>
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
}

/** Keeps a usage-limit failure quiet while another saved account may take its turn over: one entry
 *  per chat, settled by the sweep's pass or the continuation's admission. */
export class UsageLimitSwitchHolds {
  private readonly holds = new Map<string, SwitchHold>()
  private passHeld = new Set<string>()
  private reads = new Map<string, HostUsageLimitCut | null>()

  constructor(
    private readonly deps: SwitchHoldDeps,
    readonly startedAt: number
  ) {}

  /** Whether this failed end is held now; decides once per (chat, failed turn), with no I/O. */
  holdsEnd(id: string, cut: HostUsageLimitCut | null | undefined, requestId?: string): boolean {
    if (!cut) {
      return false
    }
    const known = this.holds.get(id)
    if (known?.turnItemId === cut.turnItemId) {
      known.requestId = requestId ?? known.requestId
      return known.state !== 'done'
    }
    // Never happens while held (a new turn needs an admitted send); deliver rather than lose it.
    this.release(id)
    const fresh = !cut.signedOut && (cut.turnEndedAt ?? 0) >= this.startedAt
    const state = fresh && this.deps.eligible(id, cut) ? 'waiting' : 'done'
    this.holds.set(id, { turnItemId: cut.turnItemId, state, ...(requestId ? { requestId } : {}) })
    return state === 'waiting'
  }

  /** Whether this failed request's end is held now; only a status publish decides that. */
  held(id: string, requestId: string): boolean {
    const hold = this.holds.get(id)
    return hold?.requestId === requestId && hold.state !== 'done'
  }

  /** Keeps a held turn's failure delivery until the hold settles; false when it is not held. */
  park(id: string, turnItemId: string, deliver: () => boolean): boolean {
    const hold = this.holds.get(id)
    if (!hold || hold.state === 'done' || hold.turnItemId !== turnItemId) {
      return false
    }
    hold.parked = deliver
    return true
  }

  /** Keeps a held end's completion event until the hold settles. */
  parkEnd(id: string, requestId: string, announce: () => void): void {
    const hold = this.holds.get(id)
    if (hold && hold.state !== 'done' && hold.requestId === requestId) {
      hold.parkedEnd = announce
    }
  }

  /** Delivers what was held, as it would have been delivered at the end. */
  release(id: string): void {
    const hold = this.holds.get(id)
    if (!hold || hold.state === 'done') {
      return
    }
    hold.state = 'done'
    const { parked, parkedEnd } = hold
    hold.parked = hold.parkedEnd = undefined
    try {
      if (parked && !parked()) {
        this.replay(id, hold.turnItemId)
      }
      parkedEnd?.()
    } catch (error) {
      this.deps.logger.warn('delivering a held usage-limit failure failed', {
        scope: 'usage-limit-continue',
        error
      })
    }
    this.deps.reobserve(id)
  }

  /** A send was admitted: the held turn's continuation settles it quietly; any other send releases. */
  sendAdmitted(id: string, continuationOf: string | undefined): void {
    const hold = this.holds.get(id)
    if (!hold || hold.state === 'done') {
      return
    }
    if (continuationOf !== hold.turnItemId) {
      this.release(id)
      return
    }
    hold.state = 'done'
    hold.parked = hold.parkedEnd = undefined
    this.deps.reobserve(id)
  }

  /** Chats held as a pass starts; one held later waits for the next pass. */
  beginPass(): void {
    this.passHeld = new Set([...this.holds].flatMap(([id, h]) => (h.state === 'done' ? [] : [id])))
    this.reads = new Map()
  }

  /** The pass's own read of a chat's current cut. */
  noteRead(id: string, read: HostUsageLimitCut | null): void {
    if (this.passHeld.has(id)) {
      this.reads.set(id, read)
    }
    // A cut from before this process, once per process: a quit may have held its failure.
    const known = this.holds.get(id)
    const before = read?.chain === 0 && (read.turnEndedAt ?? Infinity) < this.startedAt
    if (read && before && !(known?.turnItemId === read.turnItemId && known.replayed)) {
      this.holds.set(id, { turnItemId: read.turnItemId, state: 'done', replayed: true })
      this.replay(id, read.turnItemId)
    }
  }

  /** Not awaited: opening a chat to read its failure never holds up the sweep. */
  private replay(id: string, turnItemId: string): void {
    void this.deps.replay?.(id, turnItemId).catch((error: unknown) =>
      this.deps.logger.warn('replaying a usage-limit failure failed', {
        scope: 'usage-limit-continue',
        error
      })
    )
  }

  /** Each chat held when the pass started is kept or released by what the pass read and did. */
  endPass(applied: SwitchPassResult | undefined): void {
    for (const id of this.passHeld) {
      const hold = this.holds.get(id)
      const read = this.reads.get(id)
      if (!hold || hold.state === 'done') {
        continue
      }
      if (!read || read.turnItemId !== hold.turnItemId) {
        this.release(id)
        continue
      }
      const result = applied?.get(id)
      if (result === 'switched') {
        // This pass attributed accounts before it switched: its attribution is stale.
        hold.state = 'switched'
      } else if (result !== 'busy') {
        if (this.deps.continuing(id, read)) {
          hold.state = 'switched'
        } else {
          this.release(id)
        }
      }
    }
  }

  /** Chats no longer open deliver what they held. */
  retain(shown: ReadonlySet<string>): void {
    for (const id of [...this.holds.keys()].filter((id) => !shown.has(id))) {
      this.release(id)
      this.holds.delete(id)
    }
  }

  clear(): void {
    this.holds.clear()
  }
}

type CandidateStore = {
  hostId: string
  getRecord: (id: string) => {
    provider: string
    location: { executionHostId: string; wslDistro: string | null }
  } | null
}

/** The sweep's own switch candidate filter: a first cut on this host, newer than the provider's floor. */
export function isAccountSwitchCandidateCut(
  store: CandidateStore,
  floors: { get(provider: string): number | undefined },
  id: string,
  cut: HostUsageLimitCut
): boolean {
  const record = store.getRecord(id)
  const at = record ? floors.get(record.provider) : undefined
  return (
    cut.chain === 0 &&
    cut.turnEndedAt !== undefined &&
    cut.fence !== undefined &&
    record !== null &&
    record.location.executionHostId === store.hostId &&
    record.location.wslDistro === null &&
    at !== undefined &&
    cut.turnEndedAt > at
  )
}

/** Sync: switching is on and the sweep's filter would take this cut now. */
export function switchTakesCut(
  host: { store: CandidateStore; usageLimitAutoContinue?: AutoContinue },
  id: string,
  cut: HostUsageLimitCut
): boolean {
  const auto = host.usageLimitAutoContinue
  const get = (provider: string) => {
    const at = auto?.automaticSwitchAdapters?.get(provider as AutomaticSwitchProvider)?.after()
    return at !== undefined && Number.isFinite(at) ? at : undefined
  }
  return (
    auto?.isAccountSwitchingEnabled?.() === true &&
    isAccountSwitchCandidateCut(host.store, { get }, id, cut)
  )
}

type AutoContinue = UsageLimitSweepDeps['host']['usageLimitAutoContinue']

/** The sweep's switch holds, judged by the facts that make it continue a chat. */
export function createUsageLimitSwitchHolds(
  deps: Pick<
    UsageLimitSweepDeps,
    'switchCandidate' | 'reobserve' | 'replayTurnFailure' | 'host' | 'now'
  >,
  sweep: {
    admits: (id: string, cut: HostUsageLimitCut) => boolean
    holds: Pick<UsageLimitAccountHolds, 'movedSince'>
    attempts: ReadonlyMap<string, UsageLimitContinueAttempt>
    readState: (id: string, cut: HostUsageLimitCut) => Published
  }
): UsageLimitSwitchHolds {
  return new UsageLimitSwitchHolds(
    {
      eligible: (id, cut) => deps.switchCandidate?.(id, cut) === true && sweep.admits(id, cut),
      continuing: (id, cut) =>
        switchContinuing(
          sweep.holds.movedSince.get(id),
          cut,
          sweep.attempts.get(id),
          sweep.readState(id, cut),
          deps.now()
        ),
      reobserve: (id) => deps.reobserve?.(id),
      replay: deps.replayTurnFailure,
      logger: deps.host.logger
    },
    deps.now()
  )
}

type Published = AgentSessionStatusSummary['usageLimitContinue']

/** The chat now launches on another account with quota, no continue was spent on it, and its
 *  continuation is due: the facts that make the sweep send it. */
function switchContinuing(
  moved: { cut: string; limitedUntil?: number } | undefined,
  cut: HostUsageLimitCut,
  attempt: UsageLimitContinueAttempt | undefined,
  published: Published,
  now: number
): boolean {
  return (
    moved?.cut === switchFreeIdentity(cut) &&
    moved.limitedUntil === undefined &&
    (attempt?.count ?? 0) === 0 &&
    !attempt?.unconfirmed &&
    published?.state === 'scheduled' &&
    !published.limitedAccount &&
    (published.continueAt ?? published.resetsAt) <= now
  )
}

/** What chat delivery asks of the sweep: a cut's continue state, and whether its failure is held. */
export type UsageLimitDeliveryHooks = {
  read: (id: string, cut: HostUsageLimitCut | null) => Published
  holdsEnd: (id: string, cut: HostUsageLimitCut | null | undefined, requestId?: string) => boolean
  held: (id: string, requestId: string) => boolean
  park: (id: string, turnItemId: string, deliver: () => boolean) => boolean
  parkEnd: (id: string, requestId: string, announce: () => void) => void
  /** Switching is on: a failed turn's mail waits for one cached cut read. */
  switching: () => boolean
}

/** What the status feed says of a cut: a republish of a chat that isn't open (a bot's replaced Home
 *  Chat, loaded again to move its queue) carries no usage-limit stop; reopened, it says its state. */
export function usageLimitDeliveryHooks(host: {
  deps: { store: OpenChatStore; usageLimitAutoContinue?: AutoContinue }
  usageLimitContinue?: Pick<StructuredAgentSessionUsageLimitContinue, 'readState' | 'switchHolds'>
}): UsageLimitDeliveryHooks {
  const holds = () => host.usageLimitContinue?.switchHolds
  return {
    read: (id, cut) =>
      cut && isUsageLimitChatOpen(host.deps.store, id)
        ? host.usageLimitContinue?.readState(id, cut)
        : undefined,
    holdsEnd: (id, cut, requestId) => holds()?.holdsEnd(id, cut, requestId) ?? false,
    held: (id, requestId) => holds()?.held(id, requestId) ?? false,
    park: (id, turnItemId, deliver) => holds()?.park(id, turnItemId, deliver) ?? false,
    parkEnd: (id, requestId, announce) => holds()?.parkEnd(id, requestId, announce),
    switching: () => host.deps.usageLimitAutoContinue?.isAccountSwitchingEnabled?.() === true
  }
}

/** Every admitted send settles a held chat: its held turn's continuation quietly, any other by
 *  delivering what was held. */
export function withSwitchHoldAdmission<
  D extends Pick<
    StructuredAgentSessionHostDeps,
    'onMessageAdmitted' | 'onUsageLimitContinuationAdmitted'
  >
>(deps: D, host: { usageLimitContinue?: { switchHolds: UsageLimitSwitchHolds } }): D {
  const holds = () => host.usageLimitContinue?.switchHolds
  // Any other message, queued and picked ones included, delivers what was held.
  const told = deps.onMessageAdmitted
  deps.onMessageAdmitted = (message) => {
    holds()?.sendAdmitted(message.sessionId, undefined)
    told?.(message)
  }
  deps.onUsageLimitContinuationAdmitted = (id, turnItemId) => holds()?.sendAdmitted(id, turnItemId)
  return deps
}
