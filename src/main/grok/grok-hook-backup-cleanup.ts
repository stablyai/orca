import { chmod, lstat, rm } from 'node:fs/promises'
import {
  durableWriteTempPath,
  renameDurable,
  writeTempFileDurable
} from '../filesystem/durable-file-write'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'
import { hasErrorCode } from '../daemon/endpoint/identity/daemon-process-inspection'
import { isOrcaOwnedRemnant, removeManagedGrokHookEntries } from './grok-hook-config-cleanup'
import { readGrokHookConfigSnapshot } from './grok-hook-config-file'
import { getGrokManagedScriptFileName } from './grok-hook-script'

type BackupAction = { kind: 'delete' } | { kind: 'rewrite'; contents: string } | null

/** Our writes keep a rolling `.bak` of the hook file, which still names Orca's script after
 * removal: delete it when only Orca's entries were in it, otherwise strip just those. */
function backupAction(config: HooksConfig | null, raw: string | null): BackupAction {
  if (!config || raw === null) {
    return null
  }
  const cleanup = removeManagedGrokHookEntries(config, getGrokManagedScriptFileName())
  if (isOrcaOwnedRemnant(cleanup.config)) {
    return { kind: 'delete' }
  }
  return cleanup.removedAny
    ? { kind: 'rewrite', contents: `${JSON.stringify(cleanup.config, null, 2)}\n` }
    : null
}

function warnUnlessMissing(error: unknown): void {
  if (!hasErrorCode(error, 'ENOENT')) {
    console.warn('[grok] could not clean the hook backup:', error)
  }
}

/** Swap in a complete copy, so a failed write keeps the previous recoverable backup.
 * Not the editor-save writer: this module is CLI-reachable, and that writer's graph would ship
 * in the shared CLI chunk that budgeted workers load. */
async function replaceBackup(backup: string, contents: string, mode: number): Promise<void> {
  const tempPath = durableWriteTempPath(backup)
  try {
    await writeTempFileDurable(tempPath, contents, mode)
    // The creation mode is filtered by the umask; keep the backup's own permissions.
    await chmod(tempPath, mode)
    await renameDurable(tempPath, backup)
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined)
  }
}

/** Shared by both removal paths: no synchronous fs calls. */
export async function removeGrokHookBackupEntriesAsync(configPath: string): Promise<void> {
  const backup = `${configPath}.bak`
  try {
    const backupStats = await lstat(backup)
    if (backupStats.isSymbolicLink()) {
      return
    }
    const snapshot = await readGrokHookConfigSnapshot(backup)
    const action = backupAction(snapshot.config, snapshot.raw)
    if (action?.kind === 'delete') {
      await rm(backup, { force: true })
    } else if (action?.kind === 'rewrite') {
      await replaceBackup(backup, action.contents, backupStats.mode & 0o7777)
    }
  } catch (error) {
    warnUnlessMissing(error)
  }
}
