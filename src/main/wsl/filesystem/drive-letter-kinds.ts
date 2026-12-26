// Classifies drive letters for the runtime ask without reading any drive: its device type plus the registry's saved mapping.
import { wslMappedDriveLetterForCheck } from './wsl-mapped-drive-last-known-read'
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import {
  rememberWslMappedDriveAbsent,
  rememberWslMappedDriveRead,
  rememberWslMappedDriveUnanswered
} from './wsl-mapped-drive-last-known'
import {
  isWindowsDriveLookupHanging,
  readWindowsDriveConnections,
  type WindowsDriveConnection
} from './windows-drive-connections'

export type DriveLetterKind = { letter: string; share: string | null }

const LETTER = /^[A-Z]$/
const FIRST_BACKOFF_MS = 60_000
const MAX_BACKOFF_MS = 30 * 60_000
const TIMEOUT_MS = 5_000
// A recheck by age waits this long after Windows gave no answer in time; a direct ask does not.
const UNANSWERED_RECHECK_MS = 60_000

/**
 * HKCU\Network's saved mapping, or the device type of a letter without one, for letters this
 * logon's own answer didn't settle. Opens no drive.
 */
export function driveKindsScript(letters: readonly string[]): string {
  const list = letters.map((letter) => `'${letter}'`).join(',')
  // UTF-8 out, so a share named outside the console's code page reaches Node intact.
  return `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; foreach ($l in @(${list})) { $r = (Get-ItemProperty -Path "HKCU:\\Network\\$l" -Name RemotePath -ErrorAction SilentlyContinue).RemotePath; if ($r) { "$l||$r" } else { $t = ([System.IO.DriveInfo]::new($l)).DriveType; "$l|$t|" } }`
}

/** A mapping names the share; a fixed or removable disk without one is local; anything else stays unknown. */
export function parseDriveKinds(output: string, letters: readonly string[]): DriveLetterKind[] {
  const kinds: DriveLetterKind[] = []
  for (const line of output.split(/\r?\n/)) {
    const [letter = '', type = '', remote = ''] = line.trim().split('|')
    if (!letters.includes(letter)) {
      continue
    }
    if (remote.trim()) {
      kinds.push({ letter, share: remote.trim() })
    } else if (type === 'Fixed' || type === 'Removable') {
      kinds.push({ letter, share: null })
    }
  }
  return kinds
}

// No drive there now (an unplugged disk, a removed subst), an optical drive or a RAM disk: never a WSL share.
const NEVER_WSL_TYPES = new Set(['NoRootDirectory', 'CDRom', 'Ram'])

/** Letters with a saved or network mapping: only this logon's own answer can name those. */
function mappedLetters(output: string, letters: readonly string[]): string[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const [letter = '', type = '', remote = ''] = line.trim().split('|')
    return (type === 'Network' || remote.trim()) && letters.includes(letter) ? [letter] : []
  })
}

/** Letters the script reports as no drive, an optical drive or a RAM disk: settled, never WSL. */
function neverWslLetters(output: string): Set<string> {
  const letters = new Set<string>()
  for (const line of output.split(/\r?\n/)) {
    const [letter = '', type = '', remote = ''] = line.trim().split('|')
    if (NEVER_WSL_TYPES.has(type) && !remote.trim()) {
      letters.add(letter)
    }
  }
  return letters
}

export type DriveKindDeps = {
  run: (script: string) => Promise<string | null>
  now: () => number
}

const defaultDeps: DriveKindDeps = {
  run: async (script) => {
    const result = await runProcess({
      program: windowsPowerShellPath(),
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      timeoutMs: TIMEOUT_MS,
      maxOutputBytes: 64 * 1024
    })
    return result.timedOut || result.code !== 0 ? null : result.stdout
  },
  now: Date.now
}

/**
 * Settled answers last the session unless a caller asks for fresher (a remap shows after restart or
 * that age); a failed run backs off before it is tried again.
 */
const answers = new Map<
  string,
  // `connected`: this logon has it at the letter, not only a mapping saved in the registry.
  { kind: DriveLetterKind | null; at: number; connected: boolean }
>()
// Letters the last lookup settled nothing for: an older answer may no longer hold.
const unsettledLetters = new Set<string>()
// When Windows last gave no answer in time for a letter; cleared by its next answer.
const unansweredAt = new Map<string, number>()
let failure: { at: number; backoffMs: number } | null = null
let inFlight: Promise<void> | null = null
const unnamedWarned = new Set<string>()

function isBackingOff(deps: DriveKindDeps): boolean {
  return failure !== null && deps.now() - failure.at < failure.backoffMs
}

/** Windows first, in-process; PowerShell only for the letters it can't settle, so a slow one hides no answer. */
async function settle(letters: readonly string[], deps: DriveKindDeps): Promise<void> {
  const connections = await readWindowsDriveConnections(letters)
  const unsettled: string[] = []
  for (const letter of letters) {
    const connection = connections.get(letter)
    if (typeof connection === 'object' || connection === 'local') {
      settleDriveConnection(letter, connection, null, deps.now())
    } else {
      unsettled.push(letter)
    }
  }
  if (unsettled.length === 0) {
    return
  }
  if (isBackingOff(deps)) {
    unsettled.forEach((letter) => unsettledLetters.add(letter))
    return
  }
  const output = await deps.run(driveKindsScript(unsettled)).catch(() => null)
  if (output === null) {
    const backoffMs = Math.min((failure?.backoffMs ?? FIRST_BACKOFF_MS / 2) * 2, MAX_BACKOFF_MS)
    failure = { at: deps.now(), backoffMs }
    unsettled.forEach((letter) => unsettledLetters.add(letter))
    return
  }
  failure = null
  const mapped = new Set(mappedLetters(output, unsettled))
  const kinds = new Map(parseDriveKinds(output, unsettled).map((kind) => [kind.letter, kind]))
  const neverWsl = neverWslLetters(output)
  const at = deps.now()
  for (const letter of unsettled) {
    const kind = kinds.get(letter)
    const connection =
      (mapped.has(letter) ? connections.get(letter) : undefined) ??
      (kind ? 'local' : neverWsl.has(letter) ? 'absent' : 'unnamed')
    settleDriveConnection(letter, connection, kind?.share ?? null, at)
  }
}

/**
 * What Windows says is at `letter` in this logon settles it. The mapping saved in the registry
 * names it only when this logon has nothing there; with no current answer it has no name, and a
 * saved or last answer in WSL only gates reads. One answer per letter for every gate.
 */
export function settleDriveConnection(
  letter: string,
  connection: WindowsDriveConnection,
  saved: string | null,
  at: number
): void {
  const share =
    typeof connection === 'object' ? connection.share : connection === 'absent' ? saved : null
  const kind = share !== null || connection === 'local' ? { letter, share } : null
  unsettledLetters.delete(letter)
  if (connection === 'unanswered') {
    unansweredAt.set(letter, at)
    answers.delete(letter)
  } else {
    unansweredAt.delete(letter)
    answers.set(letter, { kind, at, connected: typeof connection === 'object' })
  }
  if (kind) {
    rememberWslMappedDriveRead(letter, share ?? `${letter}:\\`, at)
  } else if (connection === 'absent') {
    // Settles as outside WSL, but keeps a WSL answer: the letter may be a dropped session mapping.
    rememberWslMappedDriveAbsent(letter, at)
  } else {
    rememberWslMappedDriveUnanswered(letter, saved, at, connection !== 'unavailable')
    if (connection !== 'unanswered' && !unnamedWarned.has(letter)) {
      unnamedWarned.add(letter)
      console.warn(`[wsl] Drive ${letter}: could not be classified without opening it`)
    }
  }
}

/**
 * At most one PowerShell run at a time, only for letters not settled within `maxAgeMs`, or (with
 * `settledSince`) not settled since then: callers asking together share one run. Skip C: only when it is the system drive.
 */
export async function classifyDriveLetters(
  requested: readonly string[],
  deps: DriveKindDeps = defaultDeps,
  maxAgeMs = Number.POSITIVE_INFINITY,
  settledSince = Number.NEGATIVE_INFINITY
): Promise<DriveLetterKind[]> {
  const classifyC = wslMappedDriveLetterForCheck('C:') !== null
  const letters = [...new Set(requested.map((letter) => letter.toUpperCase()))].filter(
    (letter) => LETTER.test(letter) && (letter !== 'C' || classifyC)
  )
  const unsettled = (): string[] =>
    letters.filter((letter) => {
      const missedAt = unansweredAt.get(letter)
      const byAge = maxAgeMs > 0 && Number.isFinite(maxAgeMs)
      if (
        missedAt !== undefined &&
        (isWindowsDriveLookupHanging() || (byAge && deps.now() - missedAt < UNANSWERED_RECHECK_MS))
      ) {
        return false
      }
      const answer = answers.get(letter)
      return !answer || deps.now() - answer.at >= maxAgeMs || answer.at < settledSince
    })
  // Queued behind any run in flight, unless its answers already cover these letters.
  while (inFlight && unsettled().length > 0) {
    await inFlight
  }
  if (unsettled().length > 0) {
    inFlight = settle(unsettled(), deps).finally(() => {
      inFlight = null
    })
    await inFlight
  }
  return letters.flatMap((letter) => {
    const kind = answers.get(letter)?.kind
    return kind ? [kind] : []
  })
}

// Never enumerate, return or publish a share name. Neither the WSL cache nor the advisory
// is evidence for a grant or a read. Require a fresh positive answer for each operation.
export async function probeLocalDrive(
  letter: string,
  deps: DriveKindDeps = defaultDeps
): Promise<boolean> {
  if (!LETTER.test(letter) || letter === 'C') {
    return false
  }
  const script = `$ErrorActionPreference = 'Stop'; $l = '${letter}'; if (!(Test-Path -LiteralPath "HKCU:\\Network\\$l")) { ([System.IO.DriveInfo]::new($l)).DriveType.ToString() }`
  const type = (await deps.run(script).catch(() => null))?.trim()
  return type === 'Fixed' || type === 'Removable'
}

/** An advisory can learn locality without publishing a mapping to the session or WSL caches.
 * Keep only the boolean promise, scoped to this consumer, for at most ten seconds per letter. */
export function createLocalDriveAdvisory(deps: DriveKindDeps = defaultDeps) {
  const recent = new Map<string, { at: number; local: Promise<boolean> }>()
  return async (letter: string): Promise<boolean> => {
    if (!LETTER.test(letter) || letter === 'C') {
      return false
    }
    const at = deps.now()
    const prior = recent.get(letter)
    if (prior && at >= prior.at && at - prior.at < 10_000) {
      return prior.local
    }
    const local = probeLocalDrive(letter, deps)
    recent.set(letter, { at, local })
    return local
  }
}

/** When this session last classified `letter`, if it has. */
export function driveLetterClassifiedAt(letter: string): number | undefined {
  return answers.get(letter.toUpperCase())?.at
}

/** When `letter` was last asked about, answered or not. */
export function driveLetterAskedAt(letter: string): number | undefined {
  const key = letter.toUpperCase()
  return unansweredAt.get(key) ?? answers.get(key)?.at
}

/** The share the last lookup found connected at `letter`; null for none, or when it settled nothing. */
export function driveLetterShareThisSession(letter: string): string | null {
  const key = letter.toUpperCase()
  const answer = answers.get(key)
  return answer?.connected && !unsettledLetters.has(key) ? (answer.kind?.share ?? null) : null
}

/** This session's classified letters; a letter the classifier couldn't name is left out. */
export function settledDriveLetterKinds(): DriveLetterKind[] {
  return [...answers.values()].flatMap(({ kind }) => (kind ? [kind] : []))
}

export function clearDriveLetterKindsForTest(): void {
  answers.clear()
  unansweredAt.clear()
  unsettledLetters.clear()
  unnamedWarned.clear()
  failure = null
  inFlight = null
}
