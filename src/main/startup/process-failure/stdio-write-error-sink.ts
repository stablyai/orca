import process from 'node:process'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'

/** Console output is diagnostic only; a dead terminal or full log volume must not fault the host. */
export function installStdioWriteErrorSink(): void {
  for (const streamName of ['stdout', 'stderr'] as const) {
    let failed = false
    // Node re-emits a failed sync write as an async 'error' event; console swallows only the first.
    // Stdio retries at most once per event-loop turn, so output resumes once space frees up.
    process[streamName]?.on('error', (error: NodeJS.ErrnoException) => {
      if (failed) {
        return
      }
      failed = true
      try {
        // Not console: it writes to the stream that just failed.
        recordDurableCrashBreadcrumb('main_stdio_write_failed', {
          stream: streamName,
          errorCode: String(error.code ?? ''),
          // libuv has no name for some errnos (e.g. EDQUOT) and reports code UNKNOWN.
          errno: String(error.errno ?? '')
        })
      } catch {
        // The log volume that failed may also hold the trace.
      }
    })
  }
}
