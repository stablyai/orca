import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'

const MAX_REPORTS_PER_LISTENER = 5
const reports = new Map<string, number>()

/** Where the error was thrown, never its message: that can quote chat text. */
function throwSite(error: unknown): { errorName: string; reactError?: string; stack?: string } {
  if (!(error instanceof Error)) {
    return { errorName: typeof error }
  }
  const reactError = /^Minified React error #(\d+)/.exec(error.message)?.[1]
  const stack = error.stack ?? ''
  const messageAt = stack.indexOf(error.message)
  const frames = (messageAt === -1 ? stack : stack.slice(messageAt + error.message.length))
    .split('\n')
    .filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line))
    .slice(0, 4)
    // File names only: install paths can hold a person's name.
    .map((line) => line.trim().replace(/(\(|at )[^()]*[\\/](?=[^\\/]+:\d+:\d+\)?$)/, '$1'))
  return {
    errorName: error.name,
    ...(reactError ? { reactError } : {}),
    ...(frames.length > 0 ? { stack: frames.join(' | ') } : {})
  }
}

export function tellChatReadListeners(name: string, listeners: ReadonlySet<() => void>): void {
  listeners.forEach((listener) => runChatReadListener(name, listener))
}

/** Runs one reader of a chat's frames; its throw is recorded and costs no other reader its update. */
export function runChatReadListener(listener: string, run: () => void): void {
  try {
    run()
  } catch (error) {
    const reported = reports.get(listener) ?? 0
    if (reported < MAX_REPORTS_PER_LISTENER) {
      reports.set(listener, reported + 1)
      const site = throwSite(error)
      console.error(`[native-chat] chat read listener "${listener}" threw`, site)
      recordRendererCrashBreadcrumb('chat_read_listener_error', { listener, ...site })
    }
  }
}
