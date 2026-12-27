import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { removeGrokHookBackupEntriesAsync } from './grok-hook-backup-cleanup'
import { getGrokManagedCommand, getGrokManagedScriptPath } from './grok-hook-script'

// POSIX inode identity and mode bits: Windows reports synthetic modes for chmod/writeFile.
const posixIt = process.platform === 'win32' ? it.skip : it

let dir: string | undefined

afterEach(() => {
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

function writeBackup(): { dir: string; configPath: string; backup: string } {
  const backupDir = mkdtempSync(join(tmpdir(), 'grok-hook-backup-'))
  dir = backupDir
  const backup = join(backupDir, 'hooks.json.bak')
  writeFileSync(
    backup,
    JSON.stringify({
      hooks: {
        Stop: [{ command: getGrokManagedCommand(getGrokManagedScriptPath()) }],
        Notification: [{ command: 'echo user-owned' }]
      }
    })
  )
  // chmod is not filtered by the umask, unlike writeFileSync's mode option.
  chmodSync(backup, 0o640)
  return { dir: backupDir, configPath: join(backupDir, 'hooks.json'), backup }
}

// An atomic replace gives the backup a new inode; an in-place write keeps it and can truncate it.
posixIt('replaces the hook backup instead of truncating it in place', async () => {
  const { dir: backupDir, configPath, backup } = writeBackup()
  const before = statSync(backup)

  await removeGrokHookBackupEntriesAsync(configPath)

  const after = statSync(backup)
  expect(`${after.dev}:${after.ino}`).not.toBe(`${before.dev}:${before.ino}`)
  expect(JSON.parse(readFileSync(backup, 'utf8'))).toEqual({
    hooks: { Notification: [{ command: 'echo user-owned' }] }
  })
  expect(after.mode & 0o777).toBe(0o640)
  expect(readdirSync(backupDir)).toEqual(['hooks.json.bak'])
})
