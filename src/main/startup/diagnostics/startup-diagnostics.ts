export const STARTUP_DIAGNOSTICS_ENV = 'ORCA_STARTUP_DIAGNOSTICS'

export type StartupDiagnosticSink = (fd: number, text: string) => unknown

const writeStderr: StartupDiagnosticSink = (_fd, text) => process.stderr.write(text)

export function writeStartupDiagnosticLine(
  message: string,
  write: StartupDiagnosticSink = writeStderr
): void {
  try {
    write(2, message.endsWith('\n') ? message : `${message}\n`)
  } catch {
    console.error(message)
  }
}

export function isStartupDiagnosticsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[STARTUP_DIAGNOSTICS_ENV] === '1'
}

export function logStartupDiagnostic(
  event: string,
  details: Record<string, unknown> = {},
  write?: StartupDiagnosticSink
): void {
  const detailText = Object.entries(details)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ')
  writeStartupDiagnosticLine(`[startup] ${event}${detailText ? ` ${detailText}` : ''}`, write)
}

// Use in-process elapsed milliseconds; stderr-arrival timestamps include pipe buffering jitter.
export function logStartupMilestone(
  event: string,
  details: Record<string, unknown> | (() => Record<string, unknown>) = {}
): void {
  if (isStartupDiagnosticsEnabled()) {
    const t = Math.round(performance.now())
    logStartupDiagnostic(event, { t, ...(typeof details === 'function' ? details() : details) })
  }
}
