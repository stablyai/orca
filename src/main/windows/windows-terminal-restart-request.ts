export const RESTART_LOCAL_TERMINALS_ARG = '--orca-restart-local-terminals-as-administrator'

export function hasPendingElevatedTerminalRestart(): boolean {
  return process.platform === 'win32' && process.argv.includes(RESTART_LOCAL_TERMINALS_ARG)
}

export function clearElevatedTerminalRestart(): void {
  if (hasPendingElevatedTerminalRestart()) {
    process.argv = process.argv.filter((arg) => arg !== RESTART_LOCAL_TERMINALS_ARG)
  }
}
