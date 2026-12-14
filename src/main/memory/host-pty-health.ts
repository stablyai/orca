import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { HostPtyHealth } from '../../shared/diagnostics/process-stats-types'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { parseLinuxGlobalPtyLimit, SystemPtyLimit } from '../daemon/admission/system-pty-limit'
import { registeredPtyCount } from './pty-registry'

// The limit is a tunable, not a sample: re-probe it at most once a minute, and back off failed probes.
const LIMIT_SUCCESS_TTL_MS = 60_000
const LIMIT_FAILURE_TTL_MS = 10_000

// Darwin's ptmx_max is host-wide; on Linux the admission class also folds in devpts mount caps, a different scope.
const systemPtyLimit = new SystemPtyLimit()
let cachedLimit: { value: number | null; at: number } | null = null

/** macOS names cloned PTY devices ttysNNN (3 hex digits); ttys0..ttysf are static legacy nodes, not PTYs. */
export function countDarwinPtyDevices(entries: Iterable<string>): number {
  let count = 0
  for (const entry of entries) {
    if (/^ttys[0-9a-f]{3}$/.test(entry)) {
      count += 1
    }
  }
  return count
}

export function parseLinuxPtyUsage(raw: string): number | null {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) {
    return null
  }
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

async function probeHostWideLimit(): Promise<number | null> {
  if (process.platform === 'darwin') {
    return systemPtyLimit.read()
  }
  if (process.platform === 'linux') {
    // kernel.pty.nr counts every devpts instance, so only kernel.pty.max shares its scope; a mount's max= never pairs with it.
    const { buffer } = await readNodeFileWithinLimit(
      path.join(path.sep, 'proc', 'sys', 'kernel', 'pty', 'max'),
      1024
    )
    return parseLinuxGlobalPtyLimit(buffer.toString('utf8'))
  }
  return null
}

async function readHostWideLimit(): Promise<number | null> {
  const now = Date.now()
  if (cachedLimit) {
    const ttl = cachedLimit.value === null ? LIMIT_FAILURE_TTL_MS : LIMIT_SUCCESS_TTL_MS
    const elapsed = now - cachedLimit.at
    // A backward clock step must re-probe, never read a future-stamped cache as fresh.
    if (elapsed >= 0 && elapsed < ttl) {
      return cachedLimit.value
    }
  }
  const value = await probeHostWideLimit()
  cachedLimit = { value, at: now }
  return value
}

async function readUsedSlots(): Promise<number | null> {
  if (process.platform === 'darwin') {
    // devfs creates a ttysNNN node per allocated PTY and removes it on last close; no root needed.
    return countDarwinPtyDevices(await readdir(path.join(path.sep, 'dev')))
  }
  if (process.platform === 'linux') {
    const { buffer } = await readNodeFileWithinLimit(
      path.join(path.sep, 'proc', 'sys', 'kernel', 'pty', 'nr'),
      1024
    )
    return parseLinuxPtyUsage(buffer.toString('utf8'))
  }
  return null
}

/** Never throws: an unreadable probe reports unknown, and a snapshot sweep must not fail on it. */
export async function collectHostPtyHealth(): Promise<HostPtyHealth> {
  const [limit, used] = await Promise.all([
    readHostWideLimit().catch(() => null),
    readUsedSlots().catch(() => null)
  ])
  return { limit, used, orcaOwned: registeredPtyCount() }
}
