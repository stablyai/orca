import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchBriefContext, DispatchBriefRowFields } from './dispatch-brief-record'

export type { DispatchBriefContext, DispatchBriefRowFields }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseBaseDrift(value: unknown): DispatchBriefContext['baseDrift'] {
  if (!isRecord(value)) {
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
    if (!isRecord(parsed)) {
      return null
    }
    const baseDrift = parseBaseDrift(parsed.baseDrift)
    return {
      ...(parsed.nativeSubagentsEnabled === true ? { nativeSubagentsEnabled: true } : {}),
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

export function recordDispatchBriefContext(
  this: OrchestrationDb,
  dispatchId: string,
  context: DispatchBriefContext
): void {
  const hasFields =
    context.nativeSubagentsEnabled === true ||
    context.extraSpec !== undefined ||
    context.taskSpecOverride !== undefined ||
    context.baseDrift !== undefined ||
    context.gateContext !== undefined ||
    context.coordinatorHandle !== undefined ||
    context.runsInAntigravity !== undefined
  if (!hasFields) {
    return
  }
  this.withoutWorkerStatusNotice(() => {
    const existing = parseDispatchBriefContext(
      this.getDispatchContextById(dispatchId)?.brief_context
    )
    const merged: DispatchBriefContext = { ...existing, ...context }
    this.db
      .prepare('UPDATE dispatch_contexts SET brief_context = ? WHERE id = ?')
      .run(JSON.stringify(merged), dispatchId)
  })
}

export function recordDispatchBriefFetched(
  this: OrchestrationDb,
  dispatchId: string,
  at?: string
): string {
  const timestamp = at ?? new Date().toISOString()
  this.withoutWorkerStatusNotice(() => {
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
  const listeners = this.briefFetchedListeners.get(dispatchId)
  if (listeners) {
    for (const listener of listeners) {
      listener(fetchedAt)
    }
  }
  return fetchedAt
}

export function onDispatchBriefFetched(
  this: OrchestrationDb,
  dispatchId: string,
  listener: (fetchedAt: string) => void
): () => void {
  let listeners = this.briefFetchedListeners.get(dispatchId)
  if (!listeners) {
    listeners = new Set()
    this.briefFetchedListeners.set(dispatchId, listeners)
  }
  listeners.add(listener)
  return () => {
    const current = this.briefFetchedListeners.get(dispatchId)
    if (!current) {
      return
    }
    current.delete(listener)
    if (current.size === 0) {
      this.briefFetchedListeners.delete(dispatchId)
    }
  }
}

export type DispatchBriefMethods = {
  recordDispatchBriefContext: typeof recordDispatchBriefContext
  recordDispatchBriefFetched: typeof recordDispatchBriefFetched
  onDispatchBriefFetched: typeof onDispatchBriefFetched
}

export function attachDispatchBrief(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordDispatchBriefContext,
    recordDispatchBriefFetched,
    onDispatchBriefFetched
  })
}
