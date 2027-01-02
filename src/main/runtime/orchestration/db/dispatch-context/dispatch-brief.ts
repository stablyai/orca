import { OrchestrationError } from '../../orchestration-error'
import { OrchestrationStore } from '../orchestration-store'
import type { DispatchBriefContext, DispatchBriefRowFields } from './dispatch-brief-record'
import {
  distinctAskers,
  isOnePerson,
  OWNER_ACTS_FOR,
  type BotRequestAsker
} from '#shared/bots/access/bot-acts-for'
import { stampedActsFor } from '../../../../bots/access/bot-stamped-askers'
import { STRUCTURED_WORKER_INCARNATION_PREFIX } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { isPlainRecord } from '#shared/validation/plain-record'

export type { DispatchBriefContext, DispatchBriefRowFields }

function parseBaseDrift(value: unknown): DispatchBriefContext['baseDrift'] {
  if (!isPlainRecord(value)) {
    return undefined
  }
  if (
    typeof value.base !== 'string' ||
    typeof value.behind !== 'number' ||
    !Array.isArray(value.recentSubjects) ||
    !value.recentSubjects.every((subject) => typeof subject === 'string')
  ) {
    return undefined
  }
  return {
    base: value.base,
    behind: value.behind,
    recentSubjects: value.recentSubjects
  }
}

export function parseDispatchBriefContext(
  raw: string | null | undefined
): DispatchBriefContext | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainRecord(parsed)) {
      return null
    }
    const baseDrift = parseBaseDrift(parsed.baseDrift)
    return {
      ...(parsed.briefOnResume === true ? { briefOnResume: true } : {}),
      ...(typeof parsed.extraSpec === 'string' ? { extraSpec: parsed.extraSpec } : {}),
      ...(typeof parsed.taskSpecOverride === 'string'
        ? { taskSpecOverride: parsed.taskSpecOverride }
        : {}),
      ...(baseDrift ? { baseDrift } : {}),
      ...(typeof parsed.gateContext === 'string' ? { gateContext: parsed.gateContext } : {}),
      ...(typeof parsed.coordinatorHandle === 'string'
        ? { coordinatorHandle: parsed.coordinatorHandle }
        : {}),
      ...(typeof parsed.runsInAntigravity === 'boolean'
        ? { runsInAntigravity: parsed.runsInAntigravity }
        : {})
    }
  } catch {
    return null
  }
}

const STARTED_AS_WORKER = `assignee_orca_session_id = ?1
      AND process_incarnation = '${STRUCTURED_WORKER_INCARNATION_PREFIX}' || ?1`

export class DispatchBriefStore extends OrchestrationStore {
  recordDispatchBriefContext(dispatchId: string, context: DispatchBriefContext): void {
    const hasFields =
      context.briefOnResume === true ||
      context.extraSpec !== undefined ||
      context.taskSpecOverride !== undefined ||
      context.baseDrift !== undefined ||
      context.gateContext !== undefined ||
      context.coordinatorHandle !== undefined ||
      context.runsInAntigravity !== undefined
    if (!hasFields) {
      return
    }
    this.orchestration.withoutWorkerStatusNotice(() => {
      const existing = parseDispatchBriefContext(
        this.orchestration.dispatches.getDispatchContextById(dispatchId)?.brief_context
      )
      const merged: DispatchBriefContext = { ...existing, ...context }
      this.updateDispatch(dispatchId, 'brief_context', merged)
    })
  }

  /** Adds people to whom a running Dispatch acts for; no stamp is the owner's. Nobody ever leaves one.
   *  `finished`: also to one that is over, whose worker still takes their mail. */
  joinDispatchActsFor(
    dispatchId: string,
    people: readonly BotRequestAsker[],
    finished = false
  ): void {
    this.keepAnswerWithAsker(dispatchId, people)
    this.orchestration.withoutWorkerStatusNotice(() => {
      const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
      if (!dispatch || !(finished || ['pending', 'dispatched'].includes(dispatch.status))) {
        return
      }
      const now = this.workersActedFor(dispatchId)
      this.updateDispatch(dispatchId, 'acts_for', distinctAskers([...now, ...people]))
    })
  }

  /** A Dispatch's report answers a request only while whoever asked it alone writes to the worker. */
  keepAnswerWithAsker(dispatchId: string, writers: readonly BotRequestAsker[]): void {
    if (isOnePerson([...this.workersActedFor(dispatchId), ...writers])) {
      return
    }
    this.orchestration.withoutWorkerStatusNotice(() =>
      this.updateDispatch(dispatchId, 'creator_answer_delivery_id', null)
    )
  }

  /** Whom these Dispatches act for, together; no stamp is the owner's. */
  workersActedFor(...dispatchIds: string[]): BotRequestAsker[] {
    return distinctAskers(
      dispatchIds.flatMap((id) => {
        const stamp = this.orchestration.dispatches.getDispatchContextById(id)?.acts_for
        return stamp ? stampedActsFor(stamp) : OWNER_ACTS_FOR
      })
    )
  }

  /** Whom the newest Dispatch of a chat started as a worker acts for (`acts_for`), by the chat's root;
   *  null for any other chat, one that was only handed a task included. */
  workerChatStamp(root: string): string | null {
    return this.readText('acts_for', STARTED_AS_WORKER, root)
  }

  /** The Dispatch `workerChatStamp` reads. */
  workerChatDispatch(root: string): string | null {
    return this.readText('id', STARTED_AS_WORKER, root)
  }

  /** The Dispatch Orca recorded a mail from. */
  dispatchThatMailed(messageId: string): string | null {
    const recorded = 'SELECT dispatch_id FROM message_dispatch_provenance WHERE message_id = ?1'
    return this.readText('id', `id = (${recorded})`, messageId)
  }

  private readText(column: 'id' | 'brief_fetched_at' | 'acts_for', where: string, value: string) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT of one nullable TEXT column.
    const row = this.db
      .prepare(
        `SELECT ${column} AS value FROM dispatch_contexts WHERE ${where} ORDER BY rowid DESC LIMIT 1`
      )
      .get(value) as { value: string | null } | undefined
    return row?.value ?? null
  }

  private updateDispatch(
    id: string,
    column: 'brief_context' | 'acts_for' | 'creator_answer_delivery_id',
    value: object | null
  ): void {
    this.db
      .prepare(`UPDATE dispatch_contexts SET ${column} = ? WHERE id = ?`)
      .run(value && JSON.stringify(value), id)
  }

  recordDispatchBriefFetched(dispatchId: string, requireActiveWorker: boolean): string {
    const timestamp = new Date().toISOString()
    // Fence the first resumed read against stop and retry in the same write that records it.
    const updated = this.orchestration.withoutWorkerStatusNotice(() =>
      this.db
        .prepare(
          `UPDATE dispatch_contexts SET brief_fetched_at = COALESCE(brief_fetched_at, ?)
           WHERE id = ? AND (? = 0 OR EXISTS (
             SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id = dispatch_contexts.id
               AND w.agent_terminal_handle <> '' AND w.state IN ('starting', 'ready', 'start_unknown')
           ))`
        )
        .run(timestamp, dispatchId, Number(requireActiveWorker))
    )
    if (updated.changes !== 1) {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${dispatchId} is no longer active.`
      )
    }
    const fetchedAt = this.readText('brief_fetched_at', 'id = ?1', dispatchId) ?? timestamp
    const listeners = this.orchestration.briefFetchedListeners.get(dispatchId)
    if (listeners) {
      for (const listener of listeners) {
        listener(fetchedAt)
      }
    }
    return fetchedAt
  }

  onDispatchBriefFetched(dispatchId: string, listener: (fetchedAt: string) => void): () => void {
    let listeners = this.orchestration.briefFetchedListeners.get(dispatchId)
    if (!listeners) {
      listeners = new Set()
      this.orchestration.briefFetchedListeners.set(dispatchId, listeners)
    }
    listeners.add(listener)
    return () => {
      const current = this.orchestration.briefFetchedListeners.get(dispatchId)
      if (!current) {
        return
      }
      current.delete(listener)
      if (current.size === 0) {
        this.orchestration.briefFetchedListeners.delete(dispatchId)
      }
    }
  }
}
