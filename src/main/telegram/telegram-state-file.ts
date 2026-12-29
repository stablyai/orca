// Atomic private-mode file writer for ~/.orca/telegram/state.json.
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'

export async function writeAtomicStateFile(filePath: string, snapshot: string): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  try {
    await chmod(dir, 0o700)
  } catch {}
  const temp = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    const handle = await open(temp, 'wx', 0o600)
    try {
      await handle.writeFile(snapshot, 'utf8')
      await handle.chmod(0o600)
    } finally {
      await handle.close()
    }
    await renameFileWithWindowsRetryAsync(temp, filePath)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}
