import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  KeyboardLayoutKeyCharacters,
  KeyboardLayoutSnapshot
} from '../../../shared/keybindings/keyboard-layout-snapshot'

const HELPER_EXECUTABLE = 'orca-keyboard-layout'
const HELPER_TIMEOUT_MS = 1000
const MAX_HELPER_OUTPUT_BYTES = 64 * 1024

export type MacKeyboardLayoutReadResult =
  | { status: 'ok'; snapshot: KeyboardLayoutSnapshot }
  | { status: 'helper-missing' }
  | { status: 'failed' }

let cachedHelperPath: Promise<string | null> | undefined
let readInFlight: Promise<MacKeyboardLayoutReadResult> | null = null

function resolveHelperPath(): Promise<string | null> {
  if (cachedHelperPath === undefined) {
    const candidate = join(dirname(process.execPath), HELPER_EXECUTABLE)
    cachedHelperPath =
      process.platform === 'darwin'
        ? access(candidate).then(
            () => candidate,
            () => {
              cachedHelperPath = undefined
              return null
            }
          )
        : Promise.resolve(null)
  }
  return cachedHelperPath
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function parseKeyboardLayoutSnapshot(stdout: string): KeyboardLayoutSnapshot | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const record = parsed as Record<string, unknown>
  if (
    !record.keyCharacters ||
    typeof record.keyCharacters !== 'object' ||
    Array.isArray(record.keyCharacters)
  ) {
    return null
  }
  const keyCharacters: Record<string, KeyboardLayoutKeyCharacters> = {}
  for (const [code, value] of Object.entries(record.keyCharacters)) {
    if (!value || typeof value !== 'object') {
      continue
    }
    const characters = value as Record<string, unknown>
    keyCharacters[code] = {
      unmodified: optionalString(characters.unmodified),
      shifted: optionalString(characters.shifted),
      command: optionalString(characters.command),
      commandShifted: optionalString(characters.commandShifted)
    }
  }
  return {
    inputSourceId: optionalString(record.inputSourceId),
    layoutSourceId: optionalString(record.layoutSourceId),
    keyCharacters
  }
}

export function readMacKeyboardLayoutSnapshotResult(): Promise<MacKeyboardLayoutReadResult> {
  readInFlight ??= resolveHelperPath()
    .then((helperPath): Promise<MacKeyboardLayoutReadResult> | MacKeyboardLayoutReadResult =>
      helperPath ? runHelper(helperPath) : { status: 'helper-missing' }
    )
    .finally(() => {
      readInFlight = null
    })
  return readInFlight
}

export function readMacKeyboardLayoutSnapshot(): Promise<KeyboardLayoutSnapshot | null> {
  return readMacKeyboardLayoutSnapshotResult().then((result) =>
    result.status === 'ok' ? result.snapshot : null
  )
}

export async function waitForMacKeyboardLayoutSnapshotIdle(): Promise<void> {
  while (readInFlight) {
    await readInFlight
  }
}

function runHelper(helperPath: string): Promise<MacKeyboardLayoutReadResult> {
  return new Promise((resolve) => {
    execFile(
      helperPath,
      [],
      { timeout: HELPER_TIMEOUT_MS, maxBuffer: MAX_HELPER_OUTPUT_BYTES },
      (error, stdout) => {
        const snapshot = error ? null : parseKeyboardLayoutSnapshot(String(stdout).trim())
        resolve(snapshot ? { status: 'ok', snapshot } : { status: 'failed' })
      }
    )
  })
}
