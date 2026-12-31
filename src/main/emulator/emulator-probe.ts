import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Opt in because probe data can include local paths.
export const EMULATOR_PROBE_LOG = join(tmpdir(), 'orca-android-emu-probe.log')
const EMULATOR_PROBE_ENABLED = process.env.ORCA_EMULATOR_PROBE === '1'

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`
  }
  return typeof error === 'string' ? error : JSON.stringify(error)
}

const REDACTED = '[redacted]'

/** What was typed reaches the probe as `text`, in an `emulator exec` command, or in adb's `input text`. */
function withoutTypedText(key: string, value: unknown): unknown {
  if (key === 'text') {
    return REDACTED
  }
  if (key === 'command' && /\b(?:type|text|paste)\b/.test(String(value))) {
    return REDACTED
  }
  if (key === 'args' && Array.isArray(value) && /\binput\s.*\btext\b/s.test(value.join(' '))) {
    return REDACTED
  }
  return value
}

export function formatEmulatorProbe(level: string, event: string, data?: unknown): string {
  let payload = ''
  if (data !== undefined) {
    try {
      payload = ` ${JSON.stringify(data, withoutTypedText)}`
    } catch {
      payload = ' [unserializable]'
    }
  }
  return `${new Date().toISOString()} [emu:${level}] ${event}${payload}`
}

function append(text: string): void {
  try {
    appendFileSync(EMULATOR_PROBE_LOG, `${text}\n`)
  } catch {
    // Best-effort: never let logging break the feature.
  }
}

export function emulatorProbe(event: string, data?: unknown): void {
  if (!EMULATOR_PROBE_ENABLED) {
    return
  }
  const text = formatEmulatorProbe('info', event, data)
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
  const text = formatEmulatorProbe('error', event, detail)
  console.error(text)
  append(text)
}
