import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { open, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

// Unlike best-effort publication, a failed directory barrier must keep the switch fenced.
// Node cannot fsync a directory handle on Windows.
export async function syncSwitchDirectory(file: string): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  const dir = await open(dirname(file), 'r')
  try {
    await dir.sync()
  } finally {
    await dir.close()
  }
}

export async function retireSwitchJournal(
  slot: { file: string; cleanup?: boolean },
  committed: boolean
) {
  // Never leave a rolled-back journal capable of undoing a later identical independent pick.
  if (!committed) {
    try {
      await renameFileWithWindowsRetryAsync(slot.file, `${slot.file}.retired`)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    // Also sync on retry after a successful rename followed by failed fsync.
    await syncSwitchDirectory(slot.file)
  }
  try {
    await rm(committed ? slot.file : `${slot.file}.retired`, { force: true })
  } catch {
    slot.cleanup = true
  }
}
