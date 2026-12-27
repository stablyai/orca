import { isAgentSessionCompactionRow } from '../../../../shared/agent-session/conversation-context/agent-session-compaction'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type {
  JournalStepOutcome,
  JournalWriterStep,
  JournalStepsResult
} from '../../agent-session-journal/writing/journal-writer-step'
import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type { AgentSessionTurnActivity } from '../../../../shared/agent-session/agent-session-wire'
import type {
  StructuredAgentSessionEventTarget,
  StructuredAgentSessionSinkAdmission,
  StructuredAgentSessionAppendOptions,
  LiveTextRead,
  LiveTextReaders
} from './structured-agent-session-event-sink'

export type StructuredAgentSessionPublishMode = boolean | 'queue-only'

export type StructuredAgentSessionTargetPublish = (
  activity?: AgentSessionTurnActivity | null,
  renewActivity?: StructuredAgentSessionPublishMode
) => void

export type StructuredAgentSessionPublishOptions = Pick<
  StructuredAgentSessionAppendOptions,
  'lifecycle'
> & {
  coalescingKey?: string
  /** False delivers subscriber metadata updates (e.g. command/skill lists) without renewing idle time. */
  activity?: boolean
  /** True wakes automatic queued-message drain only, skipping subscriber/status/settlement fanout. */
  queueOnly?: boolean
}

export const structuredPublishKey = (o: StructuredAgentSessionPublishOptions): string => {
  const base = o.coalescingKey ?? 'publish'
  return o.queueOnly ? `${base}:queue` : o.activity === false ? `${base}:passive` : base
}

/** `fence` is the acquisition fence this sink was bound to when the publication ran. */
export type ChildWorkPublication = (
  evidence: readonly AgentChildWorkEvidence[],
  publish: (journal: SqlAgentSessionJournal, fence: number) => void
) => StructuredAgentSessionSinkAdmission

export function createLiveTextPublication(
  submit: (
    operation: Omit<StructuredAgentSessionSinkOperation, 'sequence'>
  ) => StructuredAgentSessionSinkAdmission,
  target: () => StructuredAgentSessionEventTarget | null,
  read: LiveTextRead
): () => StructuredAgentSessionSinkAdmission {
  // Asked each window, so a viewer who arrives mid-stream gets the next one. A window with no row
  // to deliver (a shortened reply, one past the live limit) is not admitted; the read it takes is
  // the one the publication would take, kept by the sources until the text grows.
  const nobodyTakes = (readers: LiveTextReaders | null | undefined): boolean =>
    readers === null ||
    (readers !== undefined &&
      (readers.groups ?? [readers]).every((group) => read(group).length === 0))
  // Streams flush together, so one decision serves every stream that grows in the same task.
  let decided: StructuredAgentSessionSinkAdmission | undefined
  return () => {
    if (decided) {
      return decided
    }
    decided = nobodyTakes(target()?.liveTextReaders?.())
      ? { accepted: true }
      : submit({
          bytes: 1,
          publicationKey: 'live-text',
          run: (bound) => {
            if (target() === bound) {
              bound.publishLiveText?.(read)
            }
          }
        })
    queueMicrotask(() => (decided = undefined))
    return decided
  }
}

export function createChildWorkPublication(
  submit: (
    operation: Omit<StructuredAgentSessionSinkOperation, 'sequence'>
  ) => StructuredAgentSessionSinkAdmission,
  current: (bound: StructuredAgentSessionEventTarget) => boolean
): ChildWorkPublication {
  return (evidence, publish) =>
    submit({
      bytes: Buffer.byteLength(JSON.stringify(evidence), 'utf8') + 64,
      run: (bound) =>
        bound.journal.readInOrder(() => {
          if (current(bound)) {
            publish(bound.journal, bound.fence)
          }
        })
    })
}

export type StructuredAgentSessionSinkOperation = {
  sequence: number
  bytes: number
  operations?: number
  workOperations?: number
  /** Only publications coalesce by key; replacing journal writes would reorder them behind later work. */
  publicationKey?: string
  /** Handover synchronously joins the journal queue in submission order. */
  run?: (target: StructuredAgentSessionEventTarget) => Promise<unknown> | void
  steps?: (target: StructuredAgentSessionEventTarget) => readonly JournalWriterStep[]
  onResolved?: (result: JournalStepsResult) => void
}

export type Admitted = StructuredAgentSessionSinkOperation & { superseded?: boolean }

/** Capture a complete synchronous source unit; ready-batch caps never divide its dependencies. */
export class StructuredAgentSessionDispatch {
  queuedWorkOperations = 0
  private pending: Admitted[] = []
  private readonly waitingPublications = new Map<string, Admitted>()
  constructor(
    private readonly flush: () => void,
    private readonly canPublish: () => boolean,
    private readonly workChanged?: () => void
  ) {}

  coalesce(operation: Admitted, replaced?: Admitted): void {
    this.changeWork(sinkWorkOperations(operation) - (replaced ? sinkWorkOperations(replaced) : 0))
    const key = operation.publicationKey
    if (key !== undefined) {
      const prior = this.waitingPublications.get(key)
      if (prior) {
        prior.superseded = true
      }
      this.waitingPublications.set(key, operation)
    }
  }

  release(operation: Admitted): void {
    this.forget(operation)
    this.changeWork(-sinkWorkOperations(operation))
  }

  private changeWork(change: number): void {
    if (change !== 0) {
      this.queuedWorkOperations += change
      this.workChanged?.()
    }
  }

  forget(operation: Admitted): void {
    const key = operation.publicationKey
    if (key !== undefined && this.waitingPublications.get(key) === operation) {
      this.waitingPublications.delete(key)
    }
  }

  push(operation: Admitted): void {
    if (this.pending.length === 0) {
      const pending = this.pending
      queueMicrotask(() => {
        if (this.pending === pending) {
          this.flush()
        }
      })
    }
    this.pending.push(operation)
  }

  take(): Admitted[] {
    const pending = this.pending
    this.pending = []
    return pending
  }

  seal(bound: StructuredAgentSessionEventTarget): StructuredAgentSessionSinkOperation | undefined {
    const dispatch = this.take()
    if (dispatch.length === 0) {
      return undefined
    }
    const prepared = dispatch.map((operation) => ({ operation, steps: operation.steps?.(bound) }))
    const steps = prepared.flatMap((entry) => entry.steps ?? [])
    const run = async () => {
      const result = steps.length
        ? await bound.journal.appendSteps(steps)
        : await bound.journal.readInOrder((): JournalStepsResult => ({ outcomes: [] }))
      notifyCompactedSteps(bound, steps, result.outcomes)
      let offset = 0
      for (const { operation, steps: selected } of prepared) {
        if (selected) {
          const count = selected.length
          const outcomes = result.outcomes.slice(offset, offset + count)
          if (outcomes.length) {
            operation.onResolved?.({ ...result, outcomes })
          }
          offset += count
        } else if (
          !operation.superseded &&
          this.canPublish() &&
          (!result.failure ||
            result.outcomes.some((outcome) => outcome.kind === 'committed' && outcome.wrote))
        ) {
          await operation.run?.(bound)
        }
      }
      if (result.failure) {
        throw restoreJournalSqlFailure(result.failure)
      }
    }
    return {
      sequence: dispatch.at(-1)!.sequence,
      bytes: dispatch.reduce((total, operation) => total + operation.bytes, 0),
      operations: dispatch.reduce((total, operation) => total + (operation.operations ?? 1), 0),
      workOperations: dispatch.reduce(
        (total, operation) => total + sinkWorkOperations(operation),
        0
      ),
      run: () =>
        run().finally(() => {
          for (const operation of dispatch) {
            this.forget(operation)
          }
        })
    }
  }
}

export function runStructuredAgentSessionSinkOperation(
  operation: StructuredAgentSessionSinkOperation,
  target: StructuredAgentSessionEventTarget
): Promise<unknown> {
  try {
    return Promise.resolve(operation.run?.(target))
  } catch (error) {
    return Promise.reject(error)
  }
}

export function notifyCompactedSteps(
  bound: Pick<StructuredAgentSessionEventTarget, 'onCompacted'>,
  steps: readonly JournalWriterStep[],
  outcomes: readonly JournalStepOutcome[]
): void {
  if (!bound.onCompacted) {
    return
  }
  const by = compactedBySteps(steps, outcomes)
  if (by) {
    bound.onCompacted(by)
  }
}

/** Imported history can come from another client, so it takes precedence over a live row. */
export function compactedBySteps(
  steps: readonly JournalWriterStep[],
  outcomes: readonly JournalStepOutcome[]
): 'agent' | 'history' | null {
  let by: 'agent' | null = null
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    const outcome = outcomes[i]
    if (outcome?.kind !== 'committed') {
      continue
    }
    if (step.kind === 'settlement') {
      // An import can find a compaction and nothing to write.
      if (step.resolution.kind === 'history-catch-up' && step.resolution.compacted === true) {
        return 'history'
      }
      continue
    }
    if (!outcome.wrote || (step.kind !== 'item' && step.kind !== 'resolved-item')) {
      continue
    }
    // Helpers share the journal, not the parent thread's prompt.
    const item = step.kind === 'item' ? step : step.resolution
    if (
      'body' in item &&
      isAgentSessionCompactionRow(item.body) &&
      isRootAgentJournalItem(step.options)
    ) {
      by = 'agent'
    }
  }
  return by
}

function sinkWorkOperations(operation: StructuredAgentSessionSinkOperation): number {
  return (
    operation.workOperations ??
    (operation.publicationKey === undefined ? (operation.operations ?? 1) : 0)
  )
}
