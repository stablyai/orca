import { wslMappedDriveLetterForCheck } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { driveLetterClassifiedAt } from '../../../wsl/filesystem/drive-letter-kinds'
import { reverifyWslMappedDrive } from '../../../wsl/filesystem/wsl-mapped-drive-verification'

async function reverifyCleanupDrive(path: string): Promise<boolean> {
  const letter = wslMappedDriveLetterForCheck(path)
  if (!letter || process.platform !== 'win32') {
    return true
  }
  const before = driveLetterClassifiedAt(letter)
  await reverifyWslMappedDrive(path, 0)
  const after = driveLetterClassifiedAt(letter)
  return after !== undefined && (before === undefined || after > before)
}

export async function refreshCleanupMappedDrives(
  paths: readonly (string | null | undefined)[],
  reverify: (path: string) => Promise<boolean> = reverifyCleanupDrive
): Promise<Set<string>> {
  const drives = new Map<string, string>()
  for (const path of paths) {
    const letter = path ? wslMappedDriveLetterForCheck(path) : null
    if (letter && path) {
      drives.set(letter, path)
    }
  }
  const failed = new Set<string>()
  await Promise.all(
    [...drives].map(async ([letter, path]) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const verified = await Promise.race([
          reverify(path),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), 5_000)
            timer.unref?.()
          })
        ])
        if (!verified) {
          failed.add(letter)
        }
      } catch {
        failed.add(letter)
      } finally {
        if (timer) {
          clearTimeout(timer)
        }
      }
    })
  )
  return failed
}
