import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { startSpan } from './tracer'
import { windowWriteTraceAttributes, type WindowWriteAttribution } from './window-write-attribution'

export type SessionWriteTraceOp =
  | 'set'
  | 'patch'
  | 'patch-entries'
  | 'close-terminal-surface'
  | 'shutdown-stage'

export function recordSessionWriteTrace(params: {
  readonly op: SessionWriteTraceOp
  readonly hostId?: string | null
  readonly outcome: 'applied' | 'unchanged' | 'skipped' | 'refused'
  readonly sender: WindowWriteAttribution | null
  readonly rejectedForeign?: boolean
}): void {
  const partitionKind =
    parseExecutionHostId(normalizeExecutionHostId(params.hostId) ?? LOCAL_EXECUTION_HOST_ID)
      ?.kind ?? 'local'
  const span = startSpan('persistence.session-write', {
    attributes: {
      kind: 'persistence',
      'session.op': params.op,
      'session.partitionKind': partitionKind,
      'session.outcome': params.outcome,
      ...(params.rejectedForeign ? { 'session.rejectedForeign': true } : {}),
      ...windowWriteTraceAttributes(params.sender ?? undefined)
    }
  })
  span.end()
}
