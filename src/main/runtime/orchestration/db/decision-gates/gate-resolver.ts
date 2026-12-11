import type { DecisionGateRow } from '../orchestration-records'

/** Who claimed a pending gate. `board` is a person's window; `terminal` and `dispatch` are CLI callers. */
export type GateResolverKind = 'board' | 'terminal' | 'dispatch'

export type GateResolver = {
  kind: GateResolverKind
  handle: string | null
  dispatch_id: string | null
  run_id: string
}

export type ExposedDecisionGate = Omit<DecisionGateRow, 'resolved_by'> & {
  resolved_by: GateResolver | null
}

export function storedGateResolver(resolver: GateResolver): string {
  return JSON.stringify({
    kind: resolver.kind,
    handle: resolver.handle,
    dispatch_id: resolver.dispatch_id,
    run_id: resolver.run_id
  })
}

/** An unreadable or absent stamp must not hide the gate. Older rows and timeouts have none. */
export function parseStoredGateResolver(raw: string | null | undefined): GateResolver | null {
  if (!raw) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isGateResolver(parsed)) {
    return null
  }
  return {
    kind: parsed.kind,
    handle: parsed.handle ?? null,
    dispatch_id: parsed.dispatch_id ?? null,
    run_id: parsed.run_id
  }
}

export function exposeDecisionGate(row: DecisionGateRow): ExposedDecisionGate {
  return { ...row, resolved_by: parseStoredGateResolver(row.resolved_by) }
}

function isGateResolver(value: unknown): value is GateResolver {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (!('kind' in value) || !isKind(value.kind)) {
    return false
  }
  if (!('run_id' in value) || typeof value.run_id !== 'string' || value.run_id.length === 0) {
    return false
  }
  const handle = 'handle' in value ? value.handle : null
  const dispatchId = 'dispatch_id' in value ? value.dispatch_id : null
  return isNullableString(handle) && isNullableString(dispatchId)
}

function isKind(value: unknown): value is GateResolverKind {
  return value === 'board' || value === 'terminal' || value === 'dispatch'
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}
