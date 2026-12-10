import { wslMappedDriveLetterForCheck } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { classifyDriveLetters } from '../../../wsl/filesystem/drive-letter-kinds'

// isSafeCleanupPath trusts a mapped-drive answer for 5 minutes; refresh anything older than 1.
const FRESH_MS = 60_000
const DEADLINE_MS = 5_000

/**
 * Re-reads where the paths' non-system drive letters map, in one classifier run under one deadline,
 * so the safe-path check sees fresh answers. A drive that doesn't answer in time keeps its chats.
 */
export async function refreshCleanupMappedDrives(
  paths: readonly (string | null | undefined)[],
  classify: (letters: string[]) => Promise<unknown> = (letters) =>
    classifyDriveLetters(letters, undefined, FRESH_MS)
): Promise<void> {
  if (process.platform !== 'win32') {
    return
  }
  const letters = new Set<string>()
  for (const path of paths) {
    const letter = path ? wslMappedDriveLetterForCheck(path) : null
    if (letter) {
      letters.add(letter)
    }
  }
  if (letters.size === 0) {
    return
  }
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
}
