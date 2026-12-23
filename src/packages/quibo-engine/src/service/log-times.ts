import { format } from 'node:util'

/** launchd writes the output to the log file as it is, so each message carries its own time. */
export function addTimesToLog(): void {
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const write = console[level].bind(console)
    console[level] = (...args: unknown[]) => write(`${new Date().toISOString()} ${format(...args)}`)
  }
}
