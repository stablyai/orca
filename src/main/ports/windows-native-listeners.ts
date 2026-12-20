import { isIP } from 'node:net'
import { isMainThread } from 'node:worker_threads'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { awaitWithinDeadline } from '../../shared/concurrency/promise-timeout-fallback'
import { getLoadedWindowsSecurity } from '../../shared/secure-storage/windows-security-addon'
import { parseAddressWithPort } from './local-workspace-port-address'
import type { RawListeningPort } from './local-workspace-port-scan-state'
import { MAX_QUEUED_CALLS } from './port-scan-command-client'

const MAX_LISTENERS = 4096
const MAX_ROW_LENGTH = 80
const NATIVE_TIMEOUT_MS = 50
const QUEUE_WAIT_MS = 25

export function parseWindowsNativeListeners(snapshot: unknown): RawListeningPort[] | undefined {
  if (
    typeof snapshot !== 'string' ||
    snapshot.length > 5 + (MAX_ROW_LENGTH + 1) * MAX_LISTENERS ||
    !snapshot.endsWith('\n')
  ) {
    return undefined
  }
  const lines = snapshot.slice(0, -1).split('\n', MAX_LISTENERS + 2)
  if (lines.length > MAX_LISTENERS + 1 || lines[0] !== String(lines.length - 1)) {
    return undefined
  }
  const ports: RawListeningPort[] = []
  for (const line of lines.slice(1)) {
    if (line.length > MAX_ROW_LENGTH) {
      return undefined
    }
    const row = /^(\d{1,10}) ((?:[\d.]+|\[[a-fA-F0-9:.]+(?:%\d{1,10})?\]):\d{1,5})$/.exec(line)
    if (!row || Number(row[1]) > 0xffffffff) {
      return undefined
    }
    const parsed = parseAddressWithPort(row[2])
    const scope = parsed?.host.split('%')[1]
    if (
      !parsed ||
      (scope !== undefined && (Number(scope) === 0 || Number(scope) > 0xffffffff)) ||
      parsed.port < 1 ||
      parsed.port > 65535 ||
      isIP(parsed.host) !== (row[2].startsWith('[') ? 6 : 4)
    ) {
      return undefined
    }
    ports.push({ ...parsed, pid: Number(row[1]) })
  }
  return ports
}

let disabled = false
let gate: PrioritySemaphore | undefined

async function readSnapshot(read: () => Promise<string>): Promise<RawListeningPort[] | undefined> {
  return parseWindowsNativeListeners(await read())
}

export async function readWindowsNativeListeners(): Promise<RawListeningPort[] | undefined> {
  if (!isMainThread || disabled) {
    return undefined
  }
  const addon = getLoadedWindowsSecurity()?.addon
  if (!addon?.tcpListenersAsync || !addon.hasNativeExport('tcpListenersAsync')) {
    return undefined
  }
  gate ??= new PrioritySemaphore(1)
  if (gate.pendingCount >= MAX_QUEUED_CALLS) {
    return undefined
  }
  const start = performance.now()
  const deadline = start + NATIVE_TIMEOUT_MS
  let release: () => void
  try {
    release = await gate.acquire(0, AbortSignal.timeout(QUEUE_WAIT_MS))
  } catch {
    return undefined
  }
  try {
    if (disabled || performance.now() - start >= QUEUE_WAIT_MS) {
      return undefined
    }
    const result = await awaitWithinDeadline(readSnapshot(addon.tcpListenersAsync), deadline, () =>
      performance.now()
    )
    // An in-flight kernel read can't be cancelled. Never queue another after a timeout.
    if (!result.ok || !result.value || performance.now() >= deadline) {
      disabled = true
      console.warn(
        '[workspace-ports] Native listener read failed or timed out. Using netstat until restart.'
      )
      return undefined
    }
    return result.value
  } finally {
    release()
  }
}
