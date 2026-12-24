// Classifies drive letters for the runtime ask without reading any drive: its device type plus the registry's saved mapping.
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import {
  rememberWslMappedDriveAbsent,
  rememberWslMappedDriveFailure,
  rememberWslMappedDriveRead
} from './wsl-mapped-drive-last-known'
import {
  isWindowsDriveLookupHanging,
  readWindowsDriveConnections
} from './windows-drive-connections'

export type DriveLetterKind = { letter: string; share: string | null }

const LETTER = /^[A-Z]$/
const FIRST_BACKOFF_MS = 60_000
const MAX_BACKOFF_MS = 30 * 60_000
const TIMEOUT_MS = 5_000
// A recheck by age waits this long after Windows gave no answer in time; a direct ask does not.
const UNANSWERED_RECHECK_MS = 60_000

/**
 * HKCU\Network's saved mapping, or the device type of a letter without one. Windows is then asked
 * what this logon has at each saved or network letter, which wins. None opens the drive.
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

/** Letters this logon may map otherwise than the script says: a saved mapping can be out of date. */
function lettersToAskWindows(output: string, letters: readonly string[]): string[] {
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
const answers = new Map<string, { kind: DriveLetterKind | null; at: number }>()
// When Windows last gave no answer in time for a letter; cleared by its next answer.
const unansweredAt = new Map<string, number>()
let failure: { at: number; backoffMs: number } | null = null
let inFlight: Promise<void> | null = null
const unnamedWarned = new Set<string>()

async function settle(letters: readonly string[], deps: DriveKindDeps): Promise<void> {
  const output = await deps.run(driveKindsScript(letters)).catch(() => null)
  if (output === null) {
    const backoffMs = Math.min((failure?.backoffMs ?? FIRST_BACKOFF_MS / 2) * 2, MAX_BACKOFF_MS)
    failure = { at: deps.now(), backoffMs }
    return
  }
  failure = null
  const asked = lettersToAskWindows(output, letters)
  const connections = await readWindowsDriveConnections(asked)
  // The saved mapping stands only when this logon has nothing at the letter.
  const found = parseDriveKinds(output, letters).flatMap((kind) => {
    const connection = asked.includes(kind.letter) ? connections.get(kind.letter) : 'absent'
    return connection === 'absent' ? [kind] : []
  })
  for (const [letter, connection] of connections) {
    if (typeof connection === 'object') {
      found.push({ letter, share: connection.share })
    }
  }
  const neverWsl = neverWslLetters(output)
  const at = deps.now()
  for (const letter of letters) {
    if (asked.includes(letter) && !connections.has(letter)) {
      unansweredAt.set(letter, at)
      continue
    }
    unansweredAt.delete(letter)
    const kind = found.find((candidate) => candidate.letter === letter) ?? null
    answers.set(letter, { kind, at })
    // One answer per letter for every gate: a remap away from WSL replaces the stale share.
    if (kind) {
      rememberWslMappedDriveRead(letter, kind.share ?? `${letter}:\\`, at)
    } else if (neverWsl.has(letter)) {
      // Settles as outside WSL, but keeps a WSL answer: the letter may be a dropped session mapping.
      rememberWslMappedDriveAbsent(letter, at)
    } else {
      // Unnamed (a network drive Windows won't name without opening it): gates fail open.
      rememberWslMappedDriveFailure(letter, at)
      if (!unnamedWarned.has(letter)) {
        unnamedWarned.add(letter)
        console.warn(`[wsl] Drive ${letter}: could not be classified without opening it`)
      }
    }
  }
}

/**
 * At most one PowerShell run at a time, only for letters not settled within `maxAgeMs`, or (with
 * `settledSince`) not settled since then: callers asking together share one run. C: is never asked.
 */
export async function classifyDriveLetters(
  requested: readonly string[],
  deps: DriveKindDeps = defaultDeps,
  maxAgeMs = Number.POSITIVE_INFINITY,
  settledSince = Number.NEGATIVE_INFINITY
): Promise<DriveLetterKind[]> {
  const letters = [...new Set(requested.map((letter) => letter.toUpperCase()))].filter(
    (letter) => LETTER.test(letter) && letter !== 'C'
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
  // Queued behind any run in flight; its answers may already cover these letters.
  while (inFlight) {
    await inFlight
  }
  const backingOff = failure !== null && deps.now() - failure.at < failure.backoffMs
  if (unsettled().length > 0 && !backingOff) {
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

/** When this session last classified `letter`, if it has. */
export function driveLetterClassifiedAt(letter: string): number | undefined {
  return answers.get(letter.toUpperCase())?.at
}

/** When `letter` was last asked about, answered or not. */
export function driveLetterAskedAt(letter: string): number | undefined {
  const key = letter.toUpperCase()
  return unansweredAt.get(key) ?? answers.get(key)?.at
}

/** This session's classified letters; a letter the classifier couldn't name is left out. */
export function settledDriveLetterKinds(): DriveLetterKind[] {
  return [...answers.values()].flatMap(({ kind }) => (kind ? [kind] : []))
}

export function clearDriveLetterKindsForTest(): void {
  answers.clear()
  unansweredAt.clear()
  unnamedWarned.clear()
  failure = null
  inFlight = null
}
