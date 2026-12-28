/**
 * The stores outside the profile that name a converted worktree, each converted once the
 * profile names the drive paths and recorded in the journal's ledger. Each is idempotent: a step
 * that crashed before its ledger entry finds its own earlier work and changes nothing.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PTY_SESSION_ID_SEPARATOR } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { JournalSqlOwner } from '../../native-chat/agent-session-journal/journal-sql-owner'
import { getHistorySessionDirName } from '../../daemon/history/storage/history-paths'
import { durableWriteTempPath, writeFileDurableSync } from '../../filesystem/durable-file-write'
import { rewriteWslMoveOrchestrationHistoryFile } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-orchestration-history-rewrite'
import { TERMINAL_HISTORY_META_MAX_BYTES } from '../../daemon/history/storage/terminal-history-file-limits'
import { readTerminalHistoryCheckpoint } from '../../daemon/history/restoration/terminal-history-checkpoint-reader'
import {
  readTerminalHistoryMetaFromDir,
  type SessionMeta
} from '../../daemon/history/storage/terminal-history-metadata'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { splitWorktreeId } from '#shared/worktree/id'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { MovedFolders } from '#shared/wsl-move/moved-folder-path'
import { hashWorktreeId } from '../../pty/history/terminal-history-id'
import { errorMessage } from '#shared/errors/error-message'
import { moveHistoryFolders, type HistoryFolderMove } from './history-folder-move'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export type WslDriveUncConversionStorePaths = {
  /** The daemon's `terminal-history`: one folder per terminal session, named by its id. */
  daemonHistoryDir: string
  /** Shell history folders keyed by the worktree id's hash, native and per distro. */
  shellHistoryRoots: readonly string[]
  orchestrationDatabasePath: string
  chatJournalDatabasePath: string
}

export type WslDriveUncConversionStore = {
  id: string
  /** Durable when it returns. */
  run: (
    worktreeIds: ReadonlyMap<string, string>,
    /** Only when the files went to another folder; a conversion only spells the same one anew. */
    movedFolders?: MovedFolders
  ) => void | Promise<void>
}

export const WSL_DRIVE_UNC_MAIN_STORE_IDS = [
  'terminal-history',
  'shell-history',
  'orchestration-history',
  'chat-journal'
] as const

/** In ledger order, as WSL_DRIVE_UNC_MAIN_STORE_IDS lists them. */
export function wslDriveUncConversionStores(
  paths: WslDriveUncConversionStorePaths
): WslDriveUncConversionStore[] {
  return [
    {
      id: 'terminal-history',
      run: (ids, moved) => renameTerminalSessions(paths.daemonHistoryDir, ids, moved)
    },
    {
      id: 'shell-history',
      run: (ids) => renameShellHistories(paths.shellHistoryRoots, ids)
    },
    {
      id: 'orchestration-history',
      run: (ids) =>
        rewriteWslMoveOrchestrationHistoryFile(paths.orchestrationDatabasePath, {
          inScope: (worktreeId) => ids.has(worktreeId),
          worktreeId: (worktreeId) => ids.get(worktreeId) ?? worktreeId
        })
    },
    {
      id: 'chat-journal',
      run: (ids) => rewriteChatJournal(paths.chatJournalDatabasePath, ids)
    }
  ]
}

/** Each store not in the ledger yet, none needs another; what fails is left for the next startup. */
export async function runRekeyStores(
  deps: { stores: readonly WslDriveUncConversionStore[]; onProgress?: () => void },
  record: {
    worktreeIds: readonly [string, string][]
    rewrittenStores: readonly string[]
    movedFolders?: MovedFolders
  },
  save: (rewrittenStores: string[]) => void
): Promise<{ store: string; detail: string } | null> {
  const worktreeIds = new Map(record.worktreeIds)
  const rewritten = [...record.rewrittenStores]
  const failed: { store: string; detail: string }[] = []
  for (const store of deps.stores) {
    if (rewritten.includes(store.id)) {
      continue
    }
    deps.onProgress?.()
    try {
      await store.run(worktreeIds, record.movedFolders)
    } catch (error) {
      failed.push({ store: store.id, detail: errorMessage(error) })
      continue
    }
    rewritten.push(store.id)
    save([...rewritten])
  }
  return failed.length > 0
    ? {
        store: failed.map(({ store }) => store).join(', '),
        detail: failed.map(({ detail }) => detail).join('; ')
      }
    : null
}

/**
 * A slept pane's session id embeds its worktree id, and the pane wakes by reattaching to that id:
 * its folder (checkpoint, output log) follows the id, so wake restores its scrollback and folder.
 * The folder holds no id of its own (meta.json is cwd, size and times).
 */
async function renameTerminalSessions(
  dir: string,
  ids: ReadonlyMap<string, string>,
  movedFolders: MovedFolders | undefined
): Promise<void> {
  if (!existsSync(dir)) {
    return
  }
  const folderOf = (worktreeId: string): string | undefined =>
    parseWslUncPath(splitWorktreeId(worktreeId)?.worktreePath ?? '')?.linuxPath
  // Its id names no folder, so it isn't among `ids`.
  const workspaceFolder = (key: string): string | undefined =>
    movedFolders?.moved.find(
      ({ folderWorkspaceId: id }) => id !== undefined && folderWorkspaceKey(id) === key
    )?.from
  const moves = readdirSync(dir).flatMap((name): HistoryFolderMove[] => {
    const sessionId = safeDecode(name)
    const at = sessionId?.lastIndexOf(PTY_SESSION_ID_SEPARATOR) ?? -1
    if (!sessionId || at <= 0) {
      return []
    }
    const oldOwner = sessionId.slice(0, at)
    const owner = ids.get(oldOwner)
    const from = join(dir, name)
    const oldFolder = movedFolders && (owner ? folderOf(oldOwner) : workspaceFolder(oldOwner))
    return [
      {
        from,
        to: owner ? join(dir, getHistorySessionDirName(`${owner}${sessionId.slice(at)}`)) : from,
        edit: async (folder) => {
          if (movedFolders && oldFolder) {
            await noteMovedFolders(folder, oldFolder, movedFolders)
          }
        }
      }
    ]
  })
  await moveHistoryFolders(moves)
}

/** Checkpoint, log and meta each name the shell's folder, so the reader maps whichever it takes. */
async function noteMovedFolders(
  dir: string,
  oldFolder: string,
  folders: MovedFolders
): Promise<void> {
  const meta = readTerminalHistoryMetaFromDir(dir)
  const movedFolders =
    meta && (await foldersForTerminal(oldFolder, folders, () => lastFoldersOf(dir, meta)))
  if (movedFolders) {
    const path = join(dir, 'meta.json')
    const payload = JSON.stringify({ ...meta, movedFolders })
    writeFileDurableSync(durableWriteTempPath(path), path, payload, 0o600)
  }
}

/** Half of what a meta.json may hold, above which the terminal's text isn't read either. */
const MAX_MOVED_FOLDERS_BYTES = TERMINAL_HISTORY_META_MAX_BYTES / 2

/** The whole move, as a shell may be in another of its worktrees; if that is too much, its own. */
async function foldersForTerminal(
  oldFolder: string,
  folders: MovedFolders,
  lastFolders: () => Promise<readonly string[]>
): Promise<MovedFolders | null> {
  const isIn = (path: string, folder: string): boolean => `${path}/`.startsWith(`${folder}/`)
  const own = folders.moved.filter(({ from }) => isIn(oldFolder, from))
  if (own.length === 0) {
    return null
  }
  const stayed = folders.stayed.filter((path) => folders.moved.some(({ from }) => isIn(path, from)))
  const whole = { ...folders, stayed }
  // Bytes with the indents a later write of the metadata adds.
  if (Buffer.byteLength(JSON.stringify(whole, null, 4)) <= MAX_MOVED_FOLDERS_BYTES) {
    return whole
  }
  const last = [oldFolder, ...(await lastFolders())]
  const holdsLast = (folder: string): boolean => last.some((path) => isIn(path, folder))
  return {
    ...folders,
    moved: folders.moved.filter(({ from }) => holdsLast(from)),
    stayed: stayed.filter(holdsLast)
  }
}

/** The folders saved for the terminal, as the distro names them; one only in its log isn't among them. */
async function lastFoldersOf(dir: string, meta: SessionMeta): Promise<string[]> {
  const read = await readTerminalHistoryCheckpoint(join(dir, 'checkpoint.json'))
  const saved = read.status === 'readable' ? read.checkpoint.cwd : null
  return [meta.cwd, meta.lastProbedCwd, saved].flatMap((cwd) =>
    typeof cwd === 'string' ? [parseWslUncPath(cwd)?.linuxPath ?? cwd] : []
  )
}

/** Bash and zsh history follows the hashed id; fish keeps its own file by session name. */
async function renameShellHistories(
  roots: readonly string[],
  ids: ReadonlyMap<string, string>
): Promise<void> {
  const moves = roots.flatMap((root) =>
    [...ids].map(([oldId, newId]): HistoryFolderMove => ({
      from: join(root, hashWorktreeId(oldId)),
      to: join(root, hashWorktreeId(newId)),
      // The history sweep keeps a folder whose meta names a live worktree, moved or not.
      edit: (folder) => rewriteShellHistoryMeta(folder, oldId, newId)
    }))
  )
  await moveHistoryFolders(moves)
}

function rewriteShellHistoryMeta(dir: string, oldId: string, newId: string): void {
  const path = join(dir, 'meta.json')
  let meta: unknown
  try {
    meta = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // Missing, or torn by a crash: the history file is what matters, and a throw here would stall
    // every later startup before the chats are re-keyed.
    return
  }
  if (isPlainRecord(meta) && meta.worktreeId === oldId) {
    const payload = JSON.stringify({ ...meta, worktreeId: newId })
    writeFileDurableSync(durableWriteTempPath(path), path, payload, 0o600)
  }
}

/** Startup hands the database to the runtime only after this owner has physically exited. */
async function rewriteChatJournal(
  databasePath: string,
  ids: ReadonlyMap<string, string>
): Promise<void> {
  if (ids.size === 0) {
    return
  }
  const owner = await JournalSqlOwner.start(databasePath, dirname(databasePath))
  try {
    if (await owner.opened()) {
      throw new Error('chat workspace conversion requires a writable journal')
    }
    const result = await owner.maintain({ kind: 'wsl-workspace-rekey', worktreeIds: [...ids] })
    if (result !== true) {
      throw new Error('chat workspace conversion did not complete')
    }
  } finally {
    await owner.close()
  }
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}
