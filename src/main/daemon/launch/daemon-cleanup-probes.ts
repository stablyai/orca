import { readFile } from 'node:fs/promises'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import {
  DAEMON_UNAVAILABLE_RECONNECT_MESSAGE,
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../protocol/daemon-errors'

import type { OrphanedDaemonCleanupResult } from './daemon-spawner-types'

export const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000

export function toUnackedExitResult(
  waitStatus: 'exited' | 'replaced' | 'timeout',
  exitedOutcome?: 'retired'
): OrphanedDaemonCleanupResult {
  if (waitStatus === 'exited') {
    return {
      cleaned: true,
      killedCount: 0,
      ...(exitedOutcome ? { idleOutcome: exitedOutcome } : {})
    }
  }
  return {
    cleaned: false,
    killedCount: 0,
    ...(waitStatus === 'replaced' ? { idleOutcome: 'replaced' as const } : {})
  }
}

export function isIdleCleanupDisconnectError(error: unknown): boolean {
  if (error instanceof DaemonEndpointOwnershipError || error instanceof DaemonRequestTimeoutError) {
    return false
  }
  if (error instanceof DaemonConnectionLostError) {
    return true
  }
  if (error instanceof DaemonProtocolError) {
    return (
      error.message === DAEMON_UNAVAILABLE_RECONNECT_MESSAGE ||
      error.message === 'Connection closed before hello response' ||
      error.message === 'Control socket closed during connection'
    )
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : ''
  return (
    code === 'ENOENT' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'EOF'
  )
}

export async function readPidRecord(pidPath: string) {
  try {
    const contents = await readFile(pidPath, 'utf8')
    const parsed = parseDaemonPidFile(contents)
    return parsed && Number.isSafeInteger(parsed.pid) && parsed.pid > 0
      ? { owner: parsed, contents }
      : null
  } catch {
    return null
  }
}

export async function waitForDaemonEndpointExit(socketPath: string): Promise<boolean> {
  const deadline = Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  while (Date.now() < deadline) {
    if (endpointIsProvenDead(await probeSocketConnect(socketPath))) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return endpointIsProvenDead(await probeSocketConnect(socketPath))
}
