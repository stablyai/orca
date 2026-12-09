// Classifies drive letters for the runtime ask without reading any drive: its device type plus the registry's saved mapping.
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

export type DriveLetterKind = { letter: string; share: string | null }

const LETTER = /^[A-Z]$/
const FIRST_BACKOFF_MS = 60_000
const MAX_BACKOFF_MS = 30 * 60_000
const TIMEOUT_MS = 5_000

/** HKCU\Network first; GetDriveType only for a letter with no saved mapping. Neither opens the drive. */
export function driveKindsScript(letters: readonly string[]): string {
  const list = letters.map((letter) => `'${letter}'`).join(',')
  return `foreach ($l in @(${list})) { $r = (Get-ItemProperty -Path "HKCU:\\Network\\$l" -Name RemotePath -ErrorAction SilentlyContinue).RemotePath; if ($r) { "$l||$r" } else { "$l|$(([System.IO.DriveInfo]::new($l)).DriveType)|" } }`
}

/** A saved mapping names the share; a fixed or removable disk without one is local; anything else stays unknown. */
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

/** Settled answers last the session (a remap shows after restart); a failed run backs off before it is tried again. */
const answers = new Map<string, DriveLetterKind | null>()
let failure: { at: number; backoffMs: number } | null = null
let inFlight: Promise<void> | null = null

async function settle(letters: readonly string[], deps: DriveKindDeps): Promise<void> {
  const output = await deps.run(driveKindsScript(letters)).catch(() => null)
  if (output === null) {
    const backoffMs = Math.min((failure?.backoffMs ?? FIRST_BACKOFF_MS / 2) * 2, MAX_BACKOFF_MS)
    failure = { at: deps.now(), backoffMs }
    return
  }
  failure = null
  const found = parseDriveKinds(output, letters)
  for (const letter of letters) {
    answers.set(letter, found.find((kind) => kind.letter === letter) ?? null)
  }
}

/** At most one PowerShell run at a time, only for letters never settled; C: is never asked. */
export async function classifyDriveLetters(
  requested: readonly string[],
  deps: DriveKindDeps = defaultDeps
): Promise<DriveLetterKind[]> {
  const letters = [...new Set(requested.map((letter) => letter.toUpperCase()))].filter(
    (letter) => LETTER.test(letter) && letter !== 'C'
  )
  const unsettled = (): string[] => letters.filter((letter) => !answers.has(letter))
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
    const kind = answers.get(letter)
    return kind ? [kind] : []
  })
}

export function clearDriveLetterKindsForTest(): void {
  answers.clear()
  failure = null
  inFlight = null
}
