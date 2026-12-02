import { randomUUID } from 'node:crypto'
import { lstat, rm, writeFile } from 'node:fs/promises'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'
import { hasErrorCode } from '../daemon/endpoint/identity/daemon-process-inspection'
import { isOrcaOwnedRemnant, removeManagedGrokHookEntries } from './grok-hook-config-cleanup'
import { readGrokHookConfigSnapshot } from './grok-hook-config-file'
import { getGrokManagedScriptFileName } from './grok-hook-script'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'

type BackupAction = { kind: 'delete' } | { kind: 'rewrite'; contents: string } | null

/** Our writes keep a rolling `.bak` of the hook file, which still names Orca's script after
 * removal: delete it when only Orca's entries were in it, otherwise strip just those. */
function backupAction(config: HooksConfig | null, raw: string | null): BackupAction {
  if (!config || raw === null) {
    return null
  }
  const cleanup = removeManagedGrokHookEntries(config, getGrokManagedScriptFileName())
  if (!cleanup.removedAny) {
    return null
  }
  if (isOrcaOwnedRemnant(cleanup.config)) {
    return { kind: 'delete' }
  }
  return { kind: 'rewrite', contents: `${JSON.stringify(cleanup.config, null, 2)}\n` }
}

function warnUnlessMissing(error: unknown): void {
  if (!hasErrorCode(error, 'ENOENT')) {
    console.warn('[grok] could not clean the hook backup:', error)
  }
}

export async function removeGrokHookBackupEntriesAsync(configPath: string): Promise<void> {
  const backup = `${configPath}.bak`
  try {
    const stat = await lstat(backup)
    if (!stat.isFile() || stat.nlink !== 1) {
      return
    }
    const snapshot = await readGrokHookConfigSnapshot(backup)
    const action = backupAction(snapshot.config, snapshot.raw)
    if (action?.kind === 'delete') {
      await rm(backup, { force: true })
    } else if (action?.kind === 'rewrite') {
      const temporary = `${backup}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, action.contents, { mode: stat.mode & 0o777, flag: 'wx' })
        await renameFileWithWindowsRetryAsync(temporary, backup)
      } finally {
        await rm(temporary, { force: true })
      }
    }
  } catch (error) {
    warnUnlessMissing(error)
  }
}
