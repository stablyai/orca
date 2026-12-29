import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'
import { errorMessage } from '../../../../../shared/errors/error-message'

// Completion errors must not starve later recovery and credit steps (#2836).
const MAX_REPORTS_PER_CONTEXT = 5
const reportCountsByContext = new Map<string, number>()

/** Guard each completion step separately so throws cannot wedge WriteBuffer and earlier settle failures cannot starve replay-guard release. */
export function runGuardedWriteCompletionStep(context: string, step: () => void): void {
  try {
    step()
  } catch (error: unknown) {
    const reported = reportCountsByContext.get(context) ?? 0
    if (reported >= MAX_REPORTS_PER_CONTEXT) {
      return
    }
    reportCountsByContext.set(context, reported + 1)
    console.error(`[terminal] write-completion step "${context}" threw`, error)
    recordRendererCrashBreadcrumb('terminal_write_completion_error', {
      context,
      errorName: error instanceof Error ? error.name : typeof error,
      errorMessage: errorMessage(error)
    })
  }
}

// A handler can fail during write(), a later parser turn or a resize flush.
export function submitTerminalWrite(
  terminal: { write: (data: string, callback: () => void) => void },
  data: string,
  onParsed: () => void,
  onWriteFailure?: () => void
): boolean {
  let settled: boolean | undefined
  const complete = (): void => {
    if (settled === undefined) {
      settled = true
      onParsed()
    }
  }
  complete.onWriteFailure = () => {
    if (settled !== undefined) {
      return
    }
    settled = false
    if (onWriteFailure) {
      runGuardedWriteCompletionStep('terminal-write-failure', onWriteFailure)
    }
  }
  try {
    terminal.write(data, complete)
    return settled !== false
  } catch {
    complete.onWriteFailure()
    return settled === true
  }
}
