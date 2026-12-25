import { ORCHESTRATION_TRACE_DISPATCH_LIMIT } from '#shared/orchestration/orchestration-run-pagination'

// A remote error's code, message and recovery data can all contain private text.
export function runTraceError(code: string | undefined, data: unknown): string {
  switch (code ?? '') {
    case 'run_trace_unavailable': {
      const info = data && typeof data === 'object' ? data : {}
      const active =
        'active' in info && info.active === true ? ' Work may still be in progress.' : ''
      const removed =
        'removed' in info && info.removed === true ? ' Removed work may still be active.' : ''
      const remote = 'remote' in info && info.remote === true ? ' Remote work is unverified.' : ''
      const held =
        'remoteHeld' in info && info.remoteHeld === true ? ' A remote placement holds a Task.' : ''
      const gap = 'incomplete' in info && info.incomplete === true ? ' History is incomplete.' : ''
      return `error: ${code}: No timed, settled Workers on this host.${active}${remote}${held}${removed}${gap}`
    }
    case 'run_trace_too_large':
      return `error: ${code}: The limit is ${ORCHESTRATION_TRACE_DISPATCH_LIMIT} each for retained Dispatches, remote placements and remote mirrors.`
    case 'run_trace_conflict':
      return `error: ${code}: Inconsistent Dispatch history. No trace was exported.`
    case 'run_trace_read_failed':
      return `error: ${code}: Could not read Run history. Retry the export.`
    case 'run_not_found':
      return `error: ${code}: Select a non-legacy Run on this host. Use --environment to select another host.`
    case 'unsupported_capability':
      return `error: ${code}: Update the connected Orca runtime to export a Run trace.`
    case 'runtime_unavailable':
      return `error: ${code}: Check that the selected Orca runtime is running.`
    case 'invalid_argument':
      return `error: ${code}: Check host selection and use --otlp with --id and no other output flags.`
    case 'forbidden':
    case 'invalid_response':
      return `error: ${code}: No Run trace was exported.`
    default:
      return 'error: runtime_error: No Run trace was exported.'
  }
}
