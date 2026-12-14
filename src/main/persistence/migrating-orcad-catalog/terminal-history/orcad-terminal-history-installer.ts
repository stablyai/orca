/**
 * Installs a moved pane's `terminal-history` blob as an interrupted session in this host's daemon
 * history folder, under an id derived from the pane. The pane's first start claims that session and
 * cold-restores the checkpoint once (history, screen and cwd); the daemon's own checkpoints take over.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { access, mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { OrcadMigrationManifest } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import {
  MOVED_PANE_HISTORY_SESSION_TAG,
  parseOrcadMigrationTerminalHistoryText,
  type OrcadMigrationTerminalHistoryDocument
} from '../../../../shared/orcad-migration/orcad-migration-terminal-history'
import { PTY_SESSION_ID_SEPARATOR } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import { isTerminalCheckpointFile } from '../../../daemon/history/restoration/terminal-history-checkpoint-reader'
import { newTerminalHistoryMeta } from '../../../daemon/history/storage/terminal-history-metadata'
import {
  durableWriteTempPath,
  syncDirectory,
  writeFileDurable
} from '../../../filesystem/durable-file-write'
import {
  getOrcadMigrationReceivedBlobPath,
  listOrcadMigrationReceivedBlobNames
} from '../blob-transfer/orcad-migration-blob-staging'
import type { OrcadMigrationRequestIdentity } from '../blob-transfer/orcad-migration-staged-file'

const UTF8 = new TextDecoder('utf-8', { fatal: true })

export function orcadMigrationTerminalHistoryKey(paneKey: string): string {
  return createHash('sha256').update(paneKey).digest('hex').slice(0, 16)
}

/** The session a moved or parked pane restores as on this host; minted for its worktree like any other. */
export function paneHistorySessionId(worktreeId: string, paneKey: string): string {
  return `${worktreeId}${PTY_SESSION_ID_SEPARATOR}${MOVED_PANE_HISTORY_SESSION_TAG}${orcadMigrationTerminalHistoryKey(paneKey)}`
}

export const movedPaneHistorySessionId = paneHistorySessionId

export function paneHistorySessionDir(historyRoot: string, sessionId: string): string {
  return join(historyRoot, getHistorySessionDirName(sessionId))
}

/** Before the commit: the bytes must be a checkpoint for a terminal pane this manifest moves. */
export function assertOrcadMigrationTerminalHistoryValid(
  key: string,
  path: string,
  manifest: OrcadMigrationManifest
): void {
  const document = decodeDocument(readFileSync(path))
  if (orcadMigrationTerminalHistoryKey(document.paneKey) !== key) {
    throw new Error('orcad_migration_terminal_history_key_mismatch')
  }
  if (!isTerminalCheckpointFile(document.checkpoint)) {
    throw new Error('orcad_migration_terminal_history_checkpoint_invalid')
  }
  if (findPaneWorktreeId(manifest, document.paneKey) === null) {
    throw new Error('orcad_migration_terminal_history_pane_not_moved')
  }
}

export type OrcadMigrationTerminalHistoryInstall = {
  migration: OrcadMigrationRequestIdentity
  root: string
  /** This host's daemon history folder (`getDaemonHistoryDir()`). */
  historyRoot: string
  /** The worktree that owns the pane on this host, or null when the pane is not here. */
  paneWorktreeId: (paneKey: string) => string | null
  /** Where a pane with no recorded folder starts: its workspace's folder on this host. */
  workspacePath: (worktreeId: string) => string | null
  now: number
}

/**
 * Idempotent: a session folder that already holds `meta.json` is the pane's own by now (restored,
 * or written since), so the blob is only deleted. A write failure keeps every blob for the retry.
 */
export async function installOrcadMigrationTerminalHistory(
  install: OrcadMigrationTerminalHistoryInstall
): Promise<void> {
  const blobs = listOrcadMigrationReceivedBlobNames(
    install.root,
    install.migration,
    'terminal-history'
  ).map((key) =>
    getOrcadMigrationReceivedBlobPath(install.root, install.migration, {
      blobKind: 'terminal-history',
      key
    })
  )
  if (blobs.length === 0) {
    return
  }
  for (const path of blobs) {
    let document: OrcadMigrationTerminalHistoryDocument | null = null
    try {
      document = decodeDocument(await readFile(path))
    } catch (error) {
      // The pre-commit check passed these bytes, so only a damaged file lands here; the pane
      // starts fresh rather than holding back the rest of the move.
      console.error(
        `[orcad-migration] dropped unreadable terminal history for ${install.migration.migrationId}:`,
        error
      )
    }
    const worktreeId = document ? install.paneWorktreeId(document.paneKey) : null
    const cwd = worktreeId ? (document?.cwd ?? install.workspacePath(worktreeId)) : null
    if (document && worktreeId && cwd) {
      await writeSessionFolder(
        install.historyRoot,
        movedPaneHistorySessionId(worktreeId, document.paneKey),
        { ...document, cwd },
        install.now
      )
    }
  }
  // Why: each session folder's own entry must reach disk before its only other copy is deleted.
  await syncDirectory(install.historyRoot)
  for (const path of blobs) {
    await rm(path, { force: true })
  }
  await syncDirectory(dirname(blobs[0]))
}

async function writeSessionFolder(
  historyRoot: string,
  sessionId: string,
  document: OrcadMigrationTerminalHistoryDocument & { cwd: string },
  now: number
): Promise<void> {
  const dir = paneHistorySessionDir(historyRoot, sessionId)
  const metaPath = join(dir, 'meta.json')
  if (await pathExists(metaPath)) {
    return
  }
  // A crash before meta.json left no session yet; redo the folder whole.
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true, mode: 0o700 })
  // Each write syncs the folder after its rename, so checkpoint.json is durable before meta.json names the session.
  const checkpointPath = join(dir, 'checkpoint.json')
  await writeFileDurable(
    durableWriteTempPath(checkpointPath),
    checkpointPath,
    JSON.stringify({ ...document.checkpoint, cwd: document.cwd }),
    0o600
  )
  // Why null endedAt: only an unended session cold-restores, and this one never ran on this host.
  const meta = newTerminalHistoryMeta(
    { cwd: document.cwd, cols: document.cols, rows: document.rows },
    null,
    now
  )
  // Why last: meta.json is what makes the folder a session.
  await writeFileDurable(durableWriteTempPath(metaPath), metaPath, JSON.stringify(meta), 0o600)
}

function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

function decodeDocument(bytes: Uint8Array): OrcadMigrationTerminalHistoryDocument {
  let text: string
  try {
    text = UTF8.decode(bytes)
  } catch {
    throw new Error('orcad_migration_terminal_history_not_utf8')
  }
  return parseOrcadMigrationTerminalHistoryText(text)
}

function findPaneWorktreeId(manifest: OrcadMigrationManifest, paneKey: string): string | null {
  const pane = parsePaneKey(paneKey)
  const session = manifest.payload.dormantState?.workspaceSession
  if (!pane || !session) {
    return null
  }
  const owner = Object.entries(session.tabsByWorktree ?? {}).find(([, tabs]) =>
    tabs.some((tab) => tab.id === pane.tabId)
  )?.[0]
  const layout = session.terminalLayoutsByTabId?.[pane.tabId]
  return owner && layout ? owner : null
}
