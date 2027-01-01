import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  KeyboardLayoutKeyCharacters,
  KeyboardLayoutSnapshot
} from '#shared/keybindings/keyboard-layout-snapshot'

const HELPER_EXECUTABLE = 'orca-keyboard-layout'
const HELPER_TIMEOUT_MS = 1000
const MAX_HELPER_OUTPUT_BYTES = 64 * 1024

let cachedHelperPath: Promise<string | null> | undefined
let cached: { snapshot: KeyboardLayoutSnapshot; keyboardType: number } | null = null
let snapshotEpoch = 0
let readKeyboardType: (() => number | null) | null = null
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

export function invalidateMacKeyboardLayoutSnapshot(): void {
  cached = null
  snapshotEpoch += 1
}

/** Allows caching while input-source changes are observed; the characters also depend on the physical keyboard, which has no notification. */
export function setMacKeyboardLayoutSnapshotCaching(reader: (() => number | null) | null): void {
  readKeyboardType = reader
  invalidateMacKeyboardLayoutSnapshot()
}

export function readMacKeyboardLayoutSnapshot(): Promise<KeyboardLayoutSnapshot | null> {
  const keyboardType = readKeyboardType?.() ?? null
  if (cached && cached.keyboardType === keyboardType) {
    return Promise.resolve(cached.snapshot)
  }
  if (readInFlight) {
    return readInFlight
  }
  const epoch = snapshotEpoch
  readInFlight = resolveHelperPath()
    .then((helperPath) => (helperPath ? runHelper(helperPath) : null))
    .then((snapshot) => {
      // A read spanning an input-source or keyboard change may carry the other layout; never cache it.
      if (
        snapshot !== null &&
        keyboardType !== null &&
        epoch === snapshotEpoch &&
        readKeyboardType?.() === keyboardType
      ) {
        cached = { snapshot, keyboardType }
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
