import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { recordUpdaterLifecycle } from './updater-lifecycle-diagnostics'

export type UpdateBlockedMarker = { pid?: number; image?: string }

export function updateBlockedMarkerPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Orca', 'update-blocked.txt') : undefined
}

export function parseUpdateBlockedMarker(content: string): UpdateBlockedMarker {
  let pid: number | undefined
  let image: string | undefined
  for (const line of content.split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (separator === -1) {
      continue
    }
    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (key === 'pid') {
      const parsed = Number.parseInt(value, 10)
      if (Number.isInteger(parsed) && parsed > 0) {
        pid = parsed
      }
    } else if (key === 'image' && value) {
      image = value
    }
  }
  return image === undefined ? { pid } : { pid, image }
}

/** Report (once) a silent install that gave up blocked, then clear its marker. Returns true when one was present. */
export function reportUpdateBlockedMarker(
  markerPath: string | undefined = updateBlockedMarkerPath(),
  record: typeof recordUpdaterLifecycle = recordUpdaterLifecycle
): boolean {
  if (!markerPath) {
    return false
  }
  let content: string
  try {
    content = readFileSync(markerPath, 'utf8')
  } catch {
    return false
  }
  const marker = parseUpdateBlockedMarker(content)
  record(
    'update_blocked_by_process',
    { ...marker },
    {
      level: 'warn',
      message:
        'A previous silent update could not close the installed app within the retry budget and installed nothing; the blocking process was recorded by the installer'
    }
  )
  try {
    unlinkSync(markerPath)
  } catch {
    // A stuck marker re-reports next launch; deleting is best-effort.
  }
  return true
}
