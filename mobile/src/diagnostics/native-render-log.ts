import { sanitizeCrashReportString } from '../../../src/shared/crash-reporting/crash-report-redaction'
import { captureBridgeError } from '../mobile-web-shell/bridge/protocol/bridge-error-capture'
import { connectionLogStore } from './connection/persisted-connection-log-store'

export const NATIVE_APP_LOG_ID = 'orca:native-app'
let sequence = 0

/** The error's stack frames only: multiline error messages can contain user content. */
export function nativeRenderErrorFrames(error: unknown): string[] {
  try {
    if (error instanceof Error && typeof error.stack === 'string') {
      const prefix = `${error.name}: ${error.message}`
      return (error.stack.startsWith(prefix) ? error.stack.slice(prefix.length) : '')
        .split(/\r?\n/)
        .filter((line) => /^\s+at /.test(line))
    }
  } catch {
    // A thrown value can have an unreadable stack getter.
  }
  return []
}

export function recordNativeRenderError(error: unknown, route: string): void {
  const ts = Date.now()
  const category = captureBridgeError(error).category
  const frames = nativeRenderErrorFrames(error).join('\n')
  connectionLogStore.append(NATIVE_APP_LOG_ID, {
    id: `native-render-${ts}-${++sequence}`,
    ts,
    level: 'error',
    code: 'native-render-failed',
    message: 'Native screen failed to render',
    detail: sanitizeCrashReportString(`/${route || 'index'}: ${category}\n${frames}`, 2_000)
  })
}
