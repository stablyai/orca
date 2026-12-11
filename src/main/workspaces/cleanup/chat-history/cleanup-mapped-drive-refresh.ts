import { wslMappedDriveLetterForCheck } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  classifyDriveLetters,
  driveLetterClassifiedAt
} from '../../../wsl/filesystem/drive-letter-kinds'

// isSafeCleanupPath trusts a mapped-drive answer for 5 minutes; refresh anything older than 1.
const FRESH_MS = 60_000
const DEADLINE_MS = 5_000

/**
 * Re-reads where the paths' non-system drive letters map, in one classifier run under one deadline,
 * and returns the letters it couldn't confirm: their chats are kept even if an older answer stands.
 */
export async function refreshCleanupMappedDrives(
  paths: readonly (string | null | undefined)[],
  classify: (letters: string[]) => Promise<unknown> = (letters) =>
    classifyDriveLetters(letters, undefined, FRESH_MS),
  platform: NodeJS.Platform = process.platform
): Promise<Set<string>> {
  if (platform !== 'win32') {
    return new Set()
  }
  const letters = new Set<string>()
  for (const path of paths) {
    const letter = path ? wslMappedDriveLetterForCheck(path) : null
    if (letter) {
      letters.add(letter)
    }
  }
  if (letters.size === 0) {
    return letters
  }
  const freshSince = Date.now() - FRESH_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      classify([...letters]).catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, DEADLINE_MS)
        timer.unref?.()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
  return new Set(
    [...letters].filter((letter) => !((driveLetterClassifiedAt(letter) ?? -1) >= freshSince))
  )
}
