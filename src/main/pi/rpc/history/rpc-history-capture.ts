import type { AgentSessionProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { drainSerializedPromiseQueue } from '../../../../shared/concurrency/keyed-serialized-operations'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { readPiEntries } from './rpc-history-catch-up'
import { piBranchInTree, piBranchSince } from './rpc-history-import'
import { encodePiHistoryClaim } from './rpc-history-journal-view'
import type { PiRpcConnection, PiRpcSession } from '../rpc-session'

export type PiHistoryResumePointWrite = {
  sessionId: string
  fence: number
  handle: AgentSessionProviderHandle
}

/** Last entry reconciled with the journal; null means the session has no entries yet. */
export type PiHistoryAnchor = { entry: string | null }

export type PiHistoryCaptureDeps = {
  /** Persist the reconciled Pi leaf and journal cursor in the open handle. */
  persistResumePoint?: (write: PiHistoryResumePointWrite) => Promise<void>
}

export type PiHistoryCaptureParts = {
  sessionId: string
  fence: number
  connection: Pick<PiRpcConnection, 'request'>
  sink: StructuredAgentSessionEventSink | undefined
  /** Wait until every timeline event is accepted by the sink. */
  drained: () => Promise<void>
  activity: () => number
  handle: () => AgentSessionProviderHandle | null
  persist?: PiHistoryCaptureDeps['persistResumePoint']
  logger: StructuredAgentSessionLogger
}

/** Save reconciled cursors off the send path; failed or superseded captures leave later opens to skip ambiguous history. */
export class PiHistoryCapture {
  private anchor: PiHistoryAnchor | undefined
  /** Claim requests so far; only the latest may commit, so an earlier capture never outlives a later one. */
  private requests = 0
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly parts: () => PiHistoryCaptureParts) {}

  // Capture is constructed before its session dependencies exist.
  static forSession(
    session: Parameters<typeof piRpcHistoryCaptureParts>[0],
    deps: () => Parameters<typeof piRpcHistoryCaptureParts>[1]
  ): PiHistoryCapture {
    return new PiHistoryCapture(() => piRpcHistoryCaptureParts(session, deps()))
  }

  /** Continue only when the opening claim reached Pi's current leaf. */
  start(anchor: PiHistoryAnchor | undefined): void {
    this.anchor = anchor
  }

  /** A row Pi wrote outside a turn shows only once a capture can claim past it; until then catch-up imports it. */
  showsIdleRow = (): boolean => this.claimableAnchor(this.parts()) !== undefined

  queueTail = (): Promise<void> => this.queue

  drain = (): Promise<void> => drainSerializedPromiseQueue(() => this.queue)

  claim(): void {
    const request = ++this.requests
    const deps = this.parts()
    const anchor = this.claimableAnchor(deps)
    if (!anchor) {
      return
    }
    const activity = deps.activity()
    this.queue = this.queue
      .then(() => this.capture(deps, anchor, activity, request))
      .catch((error: unknown) =>
        deps.logger.warn('Pi history was not claimed for catch-up', {
          scope: 'pi-history-capture',
          sessionId: deps.sessionId,
          error
        })
      )
  }

  /** A capture claims only from an anchor the open reconciled, and only when it can persist the claim. */
  private claimableAnchor(deps: PiHistoryCaptureParts): PiHistoryAnchor | undefined {
    return deps.persist ? this.anchor : undefined
  }

  private async capture(
    deps: PiHistoryCaptureParts,
    anchor: PiHistoryAnchor,
    activity: number,
    request: number
  ): Promise<void> {
    const moved = () =>
      request !== this.requests || this.anchor !== anchor || deps.activity() !== activity
    await deps.drained()
    const sink = deps.sink
    const written = await sink?.written?.()
    const history = sink?.journalHistory?.()
    if (!written?.ok || !history || moved()) {
      return
    }
    // Read before Pi's leaf: a row landing after this is not claimed.
    const through = await history.reads.cursor()
    if (moved() || sink?.journalHistory?.() !== history) {
      return
    }
    const answer = await readPiEntries(deps.connection, anchor.entry)
    const branch =
      anchor.entry === null ? piBranchInTree(answer, null) : piBranchSince(answer, anchor.entry)
    const handle = deps.handle()
    if (moved() || !branch || answer.leafId === null || !handle) {
      return
    }
    const entry = answer.leafId
    // The persisted claim governs future opens; this anchor only bounds the next read.
    this.anchor = { entry }
    await deps.persist?.({
      sessionId: deps.sessionId,
      fence: deps.fence,
      handle: {
        ...handle,
        resumeCursor: encodePiHistoryClaim({
          entry,
          epoch: through.epoch,
          sequence: through.sequence
        })
      }
    })
  }
}

function piRpcHistoryCaptureParts(
  session: Pick<PiRpcSession, 'input' | 'connection' | 'lane' | 'turns' | 'openedLink'>,
  deps: PiHistoryCaptureDeps & { logger: StructuredAgentSessionLogger }
): PiHistoryCaptureParts {
  return {
    sessionId: session.input.identity.sessionId,
    fence: session.input.fence,
    connection: session.connection,
    sink: session.input.events,
    drained: () => session.lane.drained(),
    activity: () => session.turns.activity,
    handle: () => session.openedLink?.handle ?? null,
    ...(deps.persistResumePoint ? { persist: deps.persistResumePoint } : {}),
    logger: deps.logger
  }
}

export function trackPiRetiredHistoryDrain(
  retiringHistory: Set<Promise<void>>,
  retirement: Promise<void>,
  history: Pick<PiHistoryCapture, 'drain'>
): void {
  const pending: Promise<void> = retirement
    .then(() => history.drain())
    .catch(() => undefined)
    .finally(() => void retiringHistory.delete(pending))
  retiringHistory.add(pending)
}

export async function drainPiObservedExits(
  retiring: ReadonlySet<Promise<void>>,
  sessions: ReadonlyMap<string, Pick<PiRpcSession, 'drainObservedExit'>>
): Promise<void> {
  await Promise.all([...retiring, ...[...sessions.values()].map((s) => s.drainObservedExit())])
}

export async function drainPiPendingWrites(
  retiring: ReadonlySet<Promise<void>>,
  sessions: ReadonlyMap<string, Pick<PiRpcSession, 'history'>>
): Promise<void> {
  const awaited = new Set<Promise<void>>()
  for (;;) {
    const pendingRetiring = [...retiring].filter((entry) => !awaited.has(entry))
    pendingRetiring.forEach((entry) => awaited.add(entry))
    const active = new Map(
      [...sessions.values()].map((session) => [session, session.history.queueTail()])
    )
    await Promise.all([
      ...pendingRetiring,
      ...[...active.keys()].map((session) => session.history.drain())
    ])
    if (
      [...retiring].every((entry) => awaited.has(entry)) &&
      [...sessions.values()].every(
        (session) => active.has(session) && session.history.queueTail() === active.get(session)
      )
    ) {
      return
    }
  }
}
