// Classifies drive letters for the runtime ask without reading any drive: its device type plus the registry's saved mapping.
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

export type DriveLetterKind = { letter: string; share: string | null }

const LETTER = /^[A-Z]$/
const CACHE_TTL_MS = 5 * 60_000
const TIMEOUT_MS = 5_000

/** GetDriveType and HKCU\Network only: neither opens the drive, so a distro share can't boot. */
export function driveKindsScript(letters: readonly string[]): string {
  const list = letters.map((letter) => `'${letter}'`).join(',')
  return `foreach ($l in @(${list})) { $r = (Get-ItemProperty -Path "HKCU:\\Network\\$l" -Name RemotePath -ErrorAction SilentlyContinue).RemotePath; $t = ([System.IO.DriveInfo]::new($l)).DriveType; "$l|$t|$r" }`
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

const cache = new Map<string, { kind: DriveLetterKind | null; at: number }>()

/** One PowerShell run for the letters not classified in the last few minutes; C: is never asked. */
export async function classifyDriveLetters(
  requested: readonly string[],
  deps: DriveKindDeps = defaultDeps
): Promise<DriveLetterKind[]> {
  const letters = [...new Set(requested.map((letter) => letter.toUpperCase()))].filter(
    (letter) => LETTER.test(letter) && letter !== 'C'
  )
  const stale = letters.filter((letter) => {
    const entry = cache.get(letter)
    return !entry || deps.now() - entry.at >= CACHE_TTL_MS
  })
  if (stale.length > 0) {
    const output = await deps.run(driveKindsScript(stale)).catch(() => null)
    if (output !== null) {
      const found = parseDriveKinds(output, stale)
      for (const letter of stale) {
        cache.set(letter, { kind: found.find((k) => k.letter === letter) ?? null, at: deps.now() })
      }
    }
  }
  return letters.flatMap((letter) => {
    const kind = cache.get(letter)?.kind
    return kind ? [kind] : []
  })
}

export function clearDriveLetterKindsForTest(): void {
  cache.clear()
}
