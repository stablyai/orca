import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'

const MAX_REPORTS_PER_LISTENER = 5
const reports = new Map<string, number>()

/** A frame's function and file name: the folders can hold a person's name. */
function stackFrameSite(frame: string): string {
  const caller = frame.endsWith(')') ? /^at (.*?) \(/.exec(frame)?.[1] : undefined
  const file = frame.replace(/\)$/, '').split(/[\\/]/).at(-1)!.replace(/^at /, '')
  return caller ? `at ${caller} (${file})` : `at ${file}`
}

/** Where the error was thrown, never its message: that can quote chat text. */
function throwSite(error: unknown): { errorName: string; reactError?: string; stack?: string } {
  if (!(error instanceof Error)) {
    return { errorName: typeof error }
  }
  const reactError = /^Minified React error #(\d+)/.exec(error.message)?.[1]
  const stack = error.stack ?? ''
  const messageAt = stack.indexOf(error.message)
  // A stack without this message may hold an earlier one, whose lines can look like frames.
  const frames = (messageAt === -1 ? '' : stack.slice(messageAt + error.message.length))
    .split('\n')
    .filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line))
    .slice(0, 4)
    .map((line) => stackFrameSite(line.trim()))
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
