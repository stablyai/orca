import { appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Opt in because probe data can include typed text and local paths.
export const EMULATOR_PROBE_LOG = join(tmpdir(), 'orca-android-emu-probe.log')
const EMULATOR_PROBE_ENABLED = process.env.ORCA_EMULATOR_PROBE === '1'
const MAX_PENDING_PROBE_LINES = 128
let draining = false
const pendingLines: string[] = []

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`
  }
  return typeof error === 'string' ? error : JSON.stringify(error)
}

function format(level: string, event: string, data?: unknown): string {
  let payload = ''
  if (data !== undefined) {
    try {
      payload = ` ${JSON.stringify(data)}`
    } catch {
      payload = ' [unserializable]'
    }
  }
  return `${new Date().toISOString()} [emu:${level}] ${event}${payload}`
}

function drainPendingLines(): void {
  if (draining) {
    return
  }
  const next = pendingLines.shift()
  if (next === undefined) {
    return
  }
  draining = true
  void appendFile(EMULATOR_PROBE_LOG, `${next}\n`)
    .catch(() => {
      // Best-effort: never let logging break the feature.
    })
    .finally(() => {
      draining = false
      if (pendingLines.length > 0) {
        drainPendingLines()
      }
    })
}

function append(text: string): void {
  if (pendingLines.length >= MAX_PENDING_PROBE_LINES) {
    pendingLines.shift()
  }
  pendingLines.push(text)
  drainPendingLines()
}

export function emulatorProbe(event: string, data?: unknown): void {
  if (!EMULATOR_PROBE_ENABLED) {
    return
  }
  const text = format('info', event, data)
  console.log(text)
  append(text)
}

export function emulatorProbeError(event: string, error: unknown, data?: unknown): void {
  if (!EMULATOR_PROBE_ENABLED) {
    return
  }
  const detail = {
    ...(data && typeof data === 'object' ? (data as Record<string, unknown>) : {}),
    error: errorMessage(error)
  }
  const text = format('error', event, detail)
  console.error(text)
  append(text)
}
