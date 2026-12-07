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

let cachedHelperPath: Promise<string | null> | undefined
let cachedSnapshot: KeyboardLayoutSnapshot | null = null
let snapshotEpoch = 0
let invalidationSubscribed = false
let readInFlight: Promise<KeyboardLayoutSnapshot | null> | null = null

function resolveHelperPath(): Promise<string | null> {
  if (cachedHelperPath === undefined) {
    const candidate = join(dirname(process.execPath), HELPER_EXECUTABLE)
    cachedHelperPath =
      process.platform === 'darwin'
        ? access(candidate).then(
            () => candidate,
            () => null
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
  if (!record.keyCharacters || typeof record.keyCharacters !== 'object') {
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
      shifted: optionalString(characters.shifted)
    }
  }
  return {
    inputSourceId: optionalString(record.inputSourceId),
    layoutSourceId: optionalString(record.layoutSourceId),
    keyCharacters
  }
}

export function invalidateMacKeyboardLayoutSnapshot(): void {
  cachedSnapshot = null
  snapshotEpoch += 1
}

export function setMacKeyboardLayoutSnapshotInvalidationSubscribed(subscribed: boolean): void {
  if (invalidationSubscribed === subscribed) {
    return
  }
  invalidationSubscribed = subscribed
  invalidateMacKeyboardLayoutSnapshot()
}

export function readMacKeyboardLayoutSnapshot(): Promise<KeyboardLayoutSnapshot | null> {
  if (cachedSnapshot) {
    return Promise.resolve(cachedSnapshot)
  }
  if (readInFlight) {
    return readInFlight
  }
  const epoch = snapshotEpoch
  readInFlight = resolveHelperPath()
    .then((helperPath) => (helperPath ? runHelper(helperPath) : null))
    .then((snapshot) => {
      // A read spanning an input-source change carries the old layout; never cache it.
      if (snapshot !== null && epoch === snapshotEpoch && invalidationSubscribed) {
        cachedSnapshot = snapshot
      }
      return snapshot
    })
    .finally(() => {
      readInFlight = null
    })
  return readInFlight
}

export async function waitForMacKeyboardLayoutSnapshotIdle(): Promise<void> {
  while (readInFlight) {
    await readInFlight
  }
}

function runHelper(helperPath: string): Promise<KeyboardLayoutSnapshot | null> {
  return new Promise((resolve) => {
    execFile(
      helperPath,
      [],
      { timeout: HELPER_TIMEOUT_MS, maxBuffer: MAX_HELPER_OUTPUT_BYTES },
      (error, stdout) => {
        resolve(error ? null : parseKeyboardLayoutSnapshot(String(stdout).trim()))
      }
    )
  })
}
