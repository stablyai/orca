import type { AgentJournalSnapshot } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { JournalRequestOutcome } from '../../agent-session-journal/request-failures/journal-request-failure'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  failedTaskStart,
  sameProviderChild,
  stillLastProviderChild
} from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { AgentSessionFailureWordsContext } from '../../../../shared/agent-session/failures/agent-session-failure-words'

export type StructuredAgentSessionRequestFailure = {
  sessionId: string
  agent: string
  kind: 'turn' | 'refused-send'
  id: string
  clientMessageId?: string
  workerRefusal?: () => void
  outcome: 'failure' | 'interruption'
  undeliveredTaskDispatchId?: string
  /** Ordered with journal writes, only while this turn or the start it waited on is current. */
  turn?: {
    superseded: AbortSignal
    runIfCurrent: (run: () => void) => Promise<void>
  }
  capturePendingOutput?: () => (() => boolean) | undefined
  death?: NonNullable<StructuredAgentSessionHostSession['lastEndedChild']> &
    AgentSessionFailureWordsContext
  /** Undefined when the exit fact already supplies the report. Null when the request is stale. */
  read: () => Promise<AgentJournalSnapshot | null | undefined>
}

/** A provider that died on its own while no request of it was running or failed. */
export type StructuredAgentSessionIdleDeath = {
  sessionId: string
  fence: number
  reason: string | null
}

type Death = {
  ended: NonNullable<StructuredAgentSessionHostSession['lastEndedChild']>
  /** A request failure carries this death to its readers. */
  reported: boolean
  /** The running-turn read, which may forward that failure. */
  running: Promise<void>
}

type Source = {
  journal: AgentSessionJournal
  epoch: string
  counted: Set<string>
  ended: StructuredAgentSessionHostSession['lastEndedChild']
  death?: Death
  recoveredExitRequest?: { fence: number; key: string }
  latestTurn?: string
  turnLifetime?: AbortController
}

/** The writer supplies outcome edges; the host attaches live authority and deduplicates delivery. */
export class StructuredAgentSessionRequestFailures {
  private readonly sources = new Map<string, Source>()

  constructor(
    private readonly deps: {
      sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
      onFailure: (failure: StructuredAgentSessionRequestFailure) => void
      onIdleDeath?: (death: StructuredAgentSessionIdleDeath) => void
      /** Every provider end, a failed start's and a death mid-request's too: its launch is over. */
      onLaunchEnded?: (ended: { sessionId: string; fence: number }) => void
      capturePendingOutput?: StructuredAgentSessionAdapter['capturePendingOutput']
      wordsContext?: (
        sessionId: string
      ) => AgentSessionFailureWordsContext | Promise<AgentSessionFailureWordsContext>
      onError?: (error: unknown) => void
    }
  ) {}

  forget = (sessionId: string): void => {
    this.sources.get(sessionId)?.turnLifetime?.abort()
    this.sources.delete(sessionId)
  }
  clear = (): void => {
    for (const sessionId of this.sources.keys()) {
      this.forget(sessionId)
    }
  }

  observe = (
    sessionId: string,
    journal: AgentSessionJournal,
    commit?: JournalWriterCommit
  ): void => {
    const epoch = journal.cursor().epoch
    let source = this.sources.get(sessionId)
    if (!source || source.journal !== journal || source.epoch !== epoch) {
      this.forget(sessionId)
      source = {
        journal,
        epoch,
        counted: new Set(),
        ended: this.deps.sessions.get(sessionId)?.lastEndedChild
      }
      this.sources.set(sessionId, source)
    }
    if (!commit) {
      return
    }
    const ended = this.deps.sessions.get(sessionId)?.lastEndedChild
    for (const event of commit.requestEvents ?? []) {
      if (event.epoch !== journal.physicalCursor().epoch) {
        continue
      }
      if (event.cleared) {
        source.counted.clear()
        source.turnLifetime?.abort()
        source.turnLifetime = undefined
        source.latestTurn = undefined
      }
      for (const id of event.startedTurns) {
        source.turnLifetime?.abort()
        source.turnLifetime = undefined
        source.latestTurn = id
      }
      for (const outcome of event.outcomes) {
        this.forward(sessionId, source, outcome, ended)
      }
    }
  }

  /** `settled`: the dead generation's leftovers are written, so every failure it caused was forwarded. */
  generationEnded = async (
    sessionId: string,
    options: { settled?: boolean } = {}
  ): Promise<void> => {
    const source = this.sources.get(sessionId)
    const session = this.deps.sessions.get(sessionId)
    const ended = session?.lastEndedChild
    const live = session?.child
    // A later child at the same fence would still hold what that launch was given.
    if (ended && !(live && live.fence === ended.fence && !sameProviderChild(live, ended))) {
      try {
        this.deps.onLaunchEnded?.({ sessionId, fence: ended.fence })
      } catch (error) {
        this.deps.onError?.(error)
      }
    }
    if (!source || !session || source.journal !== session.journal) {
      return
    }
    if (source.ended === ended) {
      if (options.settled) {
        await this.settleDeath(sessionId, source, ended)
      }
      return
    }
    source.ended = ended
    if (!ended?.rootGone || ended.cause !== 'exit') {
      return
    }
    const stopSettle = session.journal.stopMarks.fact()
    const exit =
      ended.observedAt === undefined
        ? undefined
        : { fence: ended.fence, observedAt: ended.observedAt }
    const running = session.journal
      .readInOrder((reads) => reads.runningRequest(stopSettle, exit))
      .then((request) => {
        if (request && this.current(sessionId, source)) {
          this.forward(
            sessionId,
            source,
            { ...request, outcome: 'interruption', linked: undefined },
            ended,
            request.mark === 'interruption'
          )
        }
      })
      .catch((error) => this.deps.onError?.(error))
    // A failed start is reported by whoever started it.
    if (!ended.duringStartup) {
      source.death = { ended, reported: false, running }
    }
    await running
    if (options.settled) {
      await this.settleDeath(sessionId, source, ended)
    }
  }

  private async settleDeath(
    sessionId: string,
    source: Source,
    ended: Source['ended']
  ): Promise<void> {
    const death = source.death
    if (!death || death.ended !== ended) {
      return
    }
    await death.running
    if (source.death !== death) {
      return
    }
    source.death = undefined
    if (!death.reported && this.current(sessionId, source)) {
      this.deps.onIdleDeath?.({
        sessionId,
        fence: death.ended.fence,
        reason: death.ended.reason
      })
    }
  }

  private current(sessionId: string, source: Source): boolean {
    return (
      this.sources.get(sessionId) === source &&
      this.deps.sessions.get(sessionId)?.journal === source.journal &&
      !source.journal.isClosed &&
      source.journal.cursor().epoch === source.epoch
    )
  }

  private forward(
    sessionId: string,
    source: Source,
    candidate: JournalRequestOutcome,
    ended: Source['ended'],
    recoveredExit = false
  ): void {
    let request = candidate
    const unexpected = (value: JournalRequestOutcome) =>
      ended?.rootGone === true &&
      ended.cause === 'exit' &&
      value.fence === ended.fence &&
      !value.personStopped
    if (request.linked && unexpected(request.linked)) {
      request = request.linked
    }
    if (request.outcome === 'interruption' && !unexpected(request)) {
      return
    }
    const key = `${request.kind}:${request.id}`
    const recovered = source.recoveredExitRequest
    if (source.counted.has(key) || (recovered?.fence === request.fence && recovered.key === key)) {
      return
    }
    if (recoveredExit) {
      // Only the latest proven exit can match a late interruption from the writer.
      source.recoveredExitRequest = { fence: request.fence, key }
    } else {
      source.counted.add(key)
    }
    if (source.death && request.fence === source.death.ended.fence) {
      source.death.reported = true
    }
    const { outcome, clientMessageId } = request
    const { journal } = source
    const session = this.deps.sessions.get(sessionId)
    const child = session?.child
    const generation = child?.fence === request.fence ? child.generation : undefined
    const pending = request.kind === 'refused-send' ? session?.workerContinue : undefined
    const workerRefusal = pending?.id === clientMessageId ? pending?.refused : undefined
    if (workerRefusal && session) {
      delete session.workerContinue
    }
    const death = outcome === 'interruption' && ended ? { ...ended } : undefined
    const failedStart = failedTaskStart(ended, request)
    const turn =
      (request.kind === 'turn' || failedStart) && outcome === 'failure'
        ? this.turnAuthority(sessionId, source, request.id, failedStart)
        : undefined
    let words:
      | AgentSessionFailureWordsContext
      | Promise<AgentSessionFailureWordsContext>
      | undefined
    this.deps.onFailure({
      sessionId,
      agent: journal.identity.agent,
      kind: request.kind,
      id: request.id,
      ...(workerRefusal ? { workerRefusal } : {}),
      ...(request.kind === 'refused-send' && clientMessageId ? { clientMessageId } : {}),
      outcome,
      undeliveredTaskDispatchId: failedStart && request.undeliveredTaskDispatchId,
      turn,
      death,
      capturePendingOutput: () =>
        clientMessageId && generation
          ? this.deps.capturePendingOutput?.({
              sessionId,
              clientMessageId,
              fence: request.fence,
              generation
            })
          : undefined,
      read: () =>
        journal.readInOrder(async (reads) => {
          if (!this.current(sessionId, source)) {
            return null
          }
          if (death?.duringStartup) {
            words ??= this.deps.wordsContext?.(sessionId)
            if (words) {
              Object.assign(death, await words)
            }
          }
          if (recoveredExit) {
            // The adapter supplied this exit's reason with its fence and time.
            return this.current(sessionId, source) ? undefined : null
          }
          const snapshot = await reads.requestFailure(request.kind, request.id)
          return this.current(sessionId, source) ? snapshot : null
        })
    })
  }

  private turnAuthority(
    sessionId: string,
    source: Source,
    id: string,
    failedStart?: Source['ended']
  ): NonNullable<StructuredAgentSessionRequestFailure['turn']> {
    // A refused send has no turn ID. Only a later turn can supersede it via turnLifetime.
    const superseded =
      !failedStart && source.latestTurn !== undefined && source.latestTurn !== id
        ? AbortSignal.abort()
        : (source.turnLifetime ??= new AbortController()).signal
    const current = () =>
      !superseded.aborted &&
      this.current(sessionId, source) &&
      (!failedStart || stillLastProviderChild(this.deps.sessions.get(sessionId), failedStart))
    return {
      superseded,
      runIfCurrent: async (run) => {
        if (current()) {
          await source.journal.readInOrder(() => {
            if (current()) {
              run()
            }
          })
        }
      }
    }
  }
}
