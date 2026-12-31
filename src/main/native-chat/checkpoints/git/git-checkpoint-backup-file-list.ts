import { lstat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { BackupEntry } from './git-checkpoint-raw-backup-rollback'

const FILE_LIST_NAME = 'files.txt'
const STAT_CONCURRENCY = 32

/** A line break in a name must not look like another entry. */
function onOneLine(text: string): string {
  return /[\r\n]/.test(text) ? JSON.stringify(text) : text
}

/** Tells the user which of their files each `blob-1` or `clean-2` in a kept backup is. */
export async function writeBackupFileList(
  backupDir: string,
  entries: readonly BackupEntry[],
  showPath: (hostPath: string) => string
): Promise<void> {
  const lines = await mapWithConcurrency(entries, STAT_CONCURRENCY, async (entry) => {
    const original = onOneLine(showPath(entry.hostPath))
    if (entry.kind === 'symlink') {
      const target = entry.target === null ? '' : ` to ${onOneLine(entry.target)}`
      return [`(link${target}): ${original}`]
    }
    if (entry.kind === 'absent') {
      return []
    }
    // The rollback moves some of them back.
    const isKept = await lstat(entry.backupPath).then(
      () => true,
      () => false
    )
    return isKept ? [`${path.basename(entry.backupPath)}: ${original}`] : []
  })
  await writeFile(path.join(backupDir, FILE_LIST_NAME), `${lines.flat().join('\n')}\n`)
}
