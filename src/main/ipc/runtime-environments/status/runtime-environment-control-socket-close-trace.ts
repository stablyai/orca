import { startSpan } from '../../../observability/tracer'
import { SharedControlCloseSampler } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-close-sampler'
import type { SharedControlSocketCloseRecord } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-types'

const closeSpans = new SharedControlCloseSampler((summary) =>
  startSpan('remote-runtime.control-socket-close-summary', {
    kind: 'client',
    attributes: summary
  }).end()
)

/**
 * A trace span per closed control socket, so a support bundle shows why a host reconnected. Past
 * the first few per environment, cause, close code and state in a window, closes are counted into
 * one summary span instead: a host refusing every dial once filled a trace with them (#58440).
 */
export function traceSharedControlSocketClose(
  environmentId: string,
  record: SharedControlSocketCloseRecord
): void {
  startSpan('remote-runtime.control-socket-close', {
    kind: 'client',
    attributes: { environmentId, ...record },
    // Decided only when a sink records spans, so the counts match what the trace would have held.
    shouldRecord: () =>
      closeSpans.admit({
        environmentId,
        cause: record.cause,
        closeCode: record.closeCode,
        state: record.state
      })
  }).end()
}
