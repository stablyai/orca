/** Set to 1 when the terminal daemon dies with the server (a container); 0 forces the relay back on. */
export const ORCA_EPHEMERAL_DAEMON_ENV = 'ORCA_EPHEMERAL_DAEMON'

/**
 * A daemon that cannot outlive the server cannot keep chats across its restart, so quit must stop
 * them with clean resume markers instead of handing them back. PID 1 is a container's init: the
 * kernel kills every process in its namespace when it exits.
 */
export function terminalDaemonIsEphemeral(
  env: NodeJS.ProcessEnv = process.env,
  pid: number = process.pid
): boolean {
  const value = env[ORCA_EPHEMERAL_DAEMON_ENV]?.trim()
  if (value === '1') {
    return true
  }
  if (value === '0') {
    return false
  }
  return pid === 1
}
