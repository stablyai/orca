/** Marks chats whose folder "Move to your Windows drive…" moved out of its distro. */
import { stat } from 'node:fs/promises'
import type { AiVaultSessionMovedTo } from '#shared/ai-vault/contracts/ai-vault-session-moved-to'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { quoteStartupArg } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { errorMessage } from '#shared/errors/error-message'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  movedDistroFolder,
  movedFolderInDistro,
  type MovedFolders
} from '#shared/wsl-move/moved-folder-path'
import { readActiveProfile } from '../../orca-profiles/profile-index-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  listDistroWorktreeMoves,
  type DistroWorktreeMove
} from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-journal'
import { movedFoldersOf } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-rekey'

export type ChatFolderMove = { movedAt: number; folders: MovedFolders }

type ChatRow = Pick<AiVaultSession, 'cwd' | 'updatedAt'> &
  Partial<
    Pick<
      AiVaultSession,
      'agent' | 'sessionId' | 'createdAt' | 'latestCwd' | 'modifiedAt' | 'resumeCommand'
    >
  > & {
    movedTo?: AiVaultSessionMovedTo | null
  }

const FOLDER_CHECK_TIMEOUT_MS = 2_000

/** The active profile's finished moves, oldest first. Reads only Orca's own journal, never a distro. */
export async function readChatFolderMoves(): Promise<ChatFolderMove[]> {
  if (process.platform !== 'win32') {
    return []
  }
  try {
    const userDataPath = getProfileUserDataPath()
    const moves = listDistroWorktreeMoves(userDataPath).filter(
      ({ phase }) => phase === 'profile-rewritten' || phase === 'finished'
    )
    if (moves.length === 0) {
      return []
    }
    const profile = await readActiveProfile(userDataPath)
    return moves
      .filter(({ profileId }) => profileId === profile?.id)
      .map((move) => ({ movedAt: Date.parse(move.createdAt), folders: chatFoldersOf(move) }))
      .toSorted((a, b) => a.movedAt - b.movedAt)
  } catch (error) {
    console.warn('[ai-vault] Could not read the moved workspaces:', errorMessage(error))
    return []
  }
}

/** Where both folders were kept, the old one is still a workspace of its own. */
export function chatFoldersOf(move: DistroWorktreeMove): MovedFolders {
  const folders = movedFoldersOf(move)
  const kept = move.worktrees.filter(({ keepsSavedState }) => keepsSavedState)
  return { ...folders, stayed: [...folders.stayed, ...kept.map(({ oldPath }) => oldPath)] }
}

/** `movedTo` for each chat of a moved folder; null where the user has to choose. */
export async function withMovedChatFolders<T extends ChatRow>(
  rows: readonly T[],
  moves: readonly ChatFolderMove[],
  filePathOf: (row: T) => string | undefined,
  folderExists: (path: string) => Promise<boolean> = isFolder
): Promise<T[]> {
  const checks = new Map<string, Promise<boolean>>()
  const exists = (path: string): Promise<boolean> => {
    const check = checks.get(path) ?? folderExists(path)
    checks.set(path, check)
    return check
  }
  const began = moves.length === 0 ? null : codexThreadStarts(rows)
  return Promise.all(
    rows.map(async (row) => {
      const movedTo = newFolderOf(row, filePathOf(row), moves, began)
      return movedTo === undefined
        ? row
        : { ...row, movedTo: movedTo && (await exists(movedTo.cwd)) ? movedTo : null }
    })
  )
}

/** The same for rows shown while a scan runs, before the new folders are looked at. */
export function withUncheckedChatFolders(
  sessions: AiVaultSession[],
  moves: readonly ChatFolderMove[]
): AiVaultSession[] {
  if (moves.length === 0) {
    return sessions
  }
  const began = codexThreadStarts(sessions)
  return sessions.map((session) =>
    newFolderOf(session, session.filePath, moves, began) === undefined
      ? session
      : { ...session, movedTo: null }
  )
}

/** Codex pages one thread into several rows, and each says only when its page began. */
function codexThreadStarts(rows: readonly ChatRow[]): Map<string, number> {
  const starts = new Map<string, number>()
  for (const { agent, sessionId, createdAt } of rows) {
    const began = Date.parse(createdAt ?? '')
    if (agent === 'codex' && sessionId && began < (starts.get(sessionId) ?? Infinity)) {
      starts.set(sessionId, began)
    }
  }
  return starts
}

function newFolderOf(
  row: ChatRow,
  filePath: string | undefined,
  moves: readonly ChatFolderMove[],
  threadStarts: ReadonlyMap<string, number> | null
): AiVaultSessionMovedTo | null | undefined {
  if (moves.length === 0 || !row.cwd) {
    return undefined
  }
  const share = parseWslUncPath(row.cwd)
  // A Linux path names no distro, but the chat's file does.
  const distro = share?.distro ?? (filePath ? parseWslUncPath(filePath)?.distro : undefined)
  const cwd = share?.linuxPath ?? row.cwd
  const began =
    (row.agent === 'codex' && row.sessionId ? threadStarts?.get(row.sessionId) : undefined) ??
    Date.parse(row.createdAt ?? '')
  const lastActive = Date.parse(row.updatedAt ?? row.modifiedAt ?? '')
  for (const { movedAt, folders } of moves) {
    // One begun after the move is no chat of the moved workspace; the path may be another's by now.
    if (!distro || distro.toLowerCase() !== folders.distro.toLowerCase() || began >= movedAt) {
      continue
    }
    const to = movedDistroFolder(cwd, folders)
    const toInDistro = movedFolderInDistro(cwd, folders)
    if (!to || !toInDistro) {
      continue
    }
    // It went on in the old folder after the move, or that can't be told.
    if (!(lastActive < movedAt) && !isInNewFolder(row.latestCwd, folders)) {
      return null
    }
    const resumeCommand = commandInFolder(row.resumeCommand, row.cwd, toInDistro)
    return { cwd: to, cwdInDistro: toInDistro, ...(resumeCommand ? { resumeCommand } : {}) }
  }
  return undefined
}

const isInNewFolder = (cwd: string | undefined, folders: MovedFolders): boolean =>
  folders.moved.some(
    ({ toInDistro }) => cwd === toInDistro || cwd?.startsWith(`${toInDistro}/`) === true
  )

function commandInFolder(command: string | undefined, from: string, to: string): string | null {
  const start = `cd ${quoteStartupArg(from, 'posix')} && `
  return command?.startsWith(start)
    ? `cd ${quoteStartupArg(to, 'posix')} && ${command.slice(start.length)}`
    : null
}

const isFolder = (path: string): Promise<boolean> =>
  withTimeout(
    stat(path).then((entry) => entry.isDirectory()),
    FOLDER_CHECK_TIMEOUT_MS,
    false
  )
