import { OrchestrationStore } from '../orchestration-store'
import type { DispatchBriefContext, DispatchBriefRowFields } from './dispatch-brief-record'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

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

export class DispatchBriefStore extends OrchestrationStore {
  recordDispatchBriefContext(dispatchId: string, context: DispatchBriefContext): void {
    const hasFields =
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
      this.db
        .prepare('UPDATE dispatch_contexts SET brief_context = ? WHERE id = ?')
        .run(JSON.stringify(merged), dispatchId)
    })
  }

  recordDispatchBriefFetched(dispatchId: string, at?: string): string {
    const timestamp = at ?? new Date().toISOString()
    this.orchestration.withoutWorkerStatusNotice(() => {
      this.db
        .prepare(
          'UPDATE dispatch_contexts SET brief_fetched_at = COALESCE(brief_fetched_at, ?) WHERE id = ?'
        )
        .run(timestamp, dispatchId)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT of brief_fetched_at returns that single nullable TEXT column.
    const row = this.db
      .prepare('SELECT brief_fetched_at FROM dispatch_contexts WHERE id = ?')
      .get(dispatchId) as { brief_fetched_at: string | null } | undefined
    const fetchedAt = row?.brief_fetched_at ?? timestamp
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
