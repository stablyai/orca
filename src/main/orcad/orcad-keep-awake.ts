// Orca Cloud keep-awake: an explicit hold that keeps a quiet sandbox awake until a set time. While it
// holds, orcad's work verdict reads busy, so the desktop's lease policy and the control plane's cron
// (which reads the same verdict from the beacon) both keep the sandbox up instead of putting it to sleep.
// The hold is a file so anything in the VM can set it: the desktop, the CLI, or an agent before a
// long unattended wait. It holds epoch ms as decimal text; anything else is no hold.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The session itself ends at 24 h; a hold further out than that is a mistake, not a hold. */
export const KEEP_AWAKE_MAX_AHEAD_MS = 24 * 60 * 60_000

export function keepAwakePath(home = homedir()): string {
  return join(home, '.orca-sandbox', 'keep-awake-until')
}

/** When the current hold ends, or null when there is none (no file, past, junk, or too far out). */
export async function readKeepAwakeUntil(
  path = keepAwakePath(),
  now = Date.now()
): Promise<number | null> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return null
  }
  const trimmed = text.trim()
  const until = /^\d{1,15}$/.test(trimmed) ? Number(trimmed) : Number.NaN
  return Number.isFinite(until) && until > now && until - now <= KEEP_AWAKE_MAX_AHEAD_MS
    ? until
    : null
}
