/** Resolve a chat's current folder for both search commands and fresh launch requests. */
import { linkedChatFolders } from './linked-chat-folders'
import type { AiVaultSessionMovedTo } from '#shared/ai-vault/contracts/ai-vault-session-moved-to'
import type {
  AiVaultChatFolderRequest,
  AiVaultPrepareSessionResumeResult
} from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { aiVaultResumeUsesOldFolder } from '#shared/ai-vault/resume/ai-vault-moved-folder'
import { buildAiVaultResumeCommand } from '#shared/ai-vault/resume/ai-vault-resume-command'
import { getAiVaultResumeCodexHome } from '#shared/ai-vault/resume/ai-vault-resume-path'
import { errorMessage } from '#shared/errors/error-message'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  movedDistroFolder,
  movedFolderInDistro,
  type MovedFolders
} from '#shared/wsl-move/moved-folder-path'
import { readActiveProfile } from '../../orca-profiles/profile-index-store'
import { parseCanonicalCodexRollout } from '../scanners/codex/codex-session-root-dedup'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  listDistroWorktreeMoves,
  type DistroWorktreeMove
} from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-journal'
import { isFolderInReach } from './moved-folder-reach'
import { movedFoldersOf } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-rekey'

type ChatFolderMove = { movedAt: number; folders: MovedFolders }

type ChatRow = Pick<AiVaultSession, 'cwd'> &
  Partial<
    Pick<
      AiVaultSession,
      'agent' | 'sessionId' | 'createdAt' | 'updatedAt' | 'latestCwd' | 'movedTo' | 'resumeCommand'
    >
  >

type ChatSource = { filePath?: string; codexHome?: string | null }

/** The active profile's finished moves, oldest first; null when unreadable. Reads only Orca's own journal, never a distro. */
export async function readChatFolderMoves(): Promise<ChatFolderMove[] | null> {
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
    if (!profile) {
      throw new Error('active_profile_unreadable')
    }
    return moves
      .filter(({ profileId }) => profileId === profile.id)
      .map((move) => ({ movedAt: Date.parse(move.createdAt), folders: chatFoldersOf(move) }))
      .toSorted((a, b) => a.movedAt - b.movedAt)
  } catch (error) {
    console.warn('[ai-vault] Could not read the moved workspaces:', errorMessage(error))
    return null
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
  moves: readonly ChatFolderMove[] | null,
  sourceOf: (row: T) => ChatSource,
  isFolder?: (path: string) => Promise<boolean>
): Promise<T[]> {
  let linked: ReturnType<typeof linkedChatFolders> | null = null
  const checks = new Map<string, Promise<boolean>>()
  const inReach = (path: string): Promise<boolean> => {
    const check = checks.get(path) ?? isFolderInReach(path, isFolder)
    checks.set(path, check)
    return check
  }
  return Promise.all(
    rows.map(async (row) => {
      const source = sourceOf(row)
      let movedTo = newFolderOf(row, source, moves)
      if (row.cwd && !isDistroChat(row.cwd, source.filePath)) {
        if (linked === null) {
          linked = linkedChatFolders()
        }
        const cwd = await linked?.(row.cwd)
        if (cwd !== undefined) {
          movedTo = cwd
            ? movedFolder(row, source, { cwd, cwdInDistro: cwd }, process.platform)
            : null
        }
      }
      return movedTo === undefined
        ? row
        : { ...row, movedTo: movedTo && (await inReach(movedTo.cwd)) ? movedTo : null }
    })
  )
}

/** Answers a start from a history row, whose list may be from before the move. */
export async function chatFolderNow(
  request: AiVaultChatFolderRequest
): Promise<AiVaultPrepareSessionResumeResult> {
  const { agent, filePath, chatFolder } = request
  const distro = isDistroChat(chatFolder.cwd, filePath)
  const [{ movedTo }] = await withMovedChatFolders<ChatRow>(
    [{ agent, ...chatFolder }],
    distro ? await readChatFolderMoves() : [],
    () => ({ filePath })
  )
  // An explicit history link requires the old folder to be absent. Offering it would be unsafe.
  if (!distro && aiVaultResumeUsesOldFolder({ agent, movedTo })) {
    throw new Error(
      movedTo
        ? 'This agent cannot resume in a different folder.'
        : 'Cannot confirm the linked workspace folder. Check both the original and current paths.'
    )
  }
  return { useRealCodexHome: false, chatFolder: movedTo === undefined ? {} : { movedTo } }
}

function isDistroChat(cwd: string, filePath?: string): boolean {
  return Boolean(parseWslUncPath(cwd) || (filePath && parseWslUncPath(filePath)))
}

function newFolderOf(
  row: ChatRow,
  source: ChatSource,
  moves: readonly ChatFolderMove[] | null
): AiVaultSessionMovedTo | null | undefined {
  if (moves?.length === 0 || !row.cwd) {
    return undefined
  }
  const { filePath } = source
  const share = parseWslUncPath(row.cwd)
  // A Linux path names no distro, but the chat's file does.
  const distro = share?.distro ?? (filePath ? parseWslUncPath(filePath)?.distro : undefined)
  if (!moves) {
    // It may have moved: ask rather than start in the old folder silently.
    return distro ? null : undefined
  }
  const cwd = share?.linuxPath ?? row.cwd
  // Codex pages one thread into several files, and a later one says only when its page began.
  const isLaterPage =
    row.agent === 'codex' && filePath && parseCanonicalCodexRollout(filePath)?.isRoot === false
  const began = isLaterPage ? Number.NaN : Date.parse(row.createdAt ?? '')
  const lastActive = Date.parse(row.updatedAt ?? '')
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
    return movedFolder(row, source, { cwd: to, cwdInDistro: toInDistro }, 'win32')
  }
  return undefined
}

/** An agent on Windows names it `D:\…`, one in the distro `/mnt/d/…`. */
function isInNewFolder(cwd: string | undefined, folders: MovedFolders): boolean {
  if (!cwd) {
    return false
  }
  const share = parseWslUncPath(cwd)
  if (share && share.distro.toLowerCase() !== folders.distro.toLowerCase()) {
    return false
  }
  const inDistro = share?.linuxPath ?? cwd
  return folders.moved.some(
    ({ to, toInDistro }) =>
      inDistro === toInDistro ||
      inDistro.startsWith(`${toInDistro}/`) ||
      isPathInsideOrEqual(to, cwd)
  )
}

/** cmd reads the doubled quotes as none, and either shell may expand the rest: it could name another folder. */
const isPlainInWindowsShells = (value: string): boolean =>
  /^[\p{L}\p{M}\p{N} _.\\/:()'@#+~[\]{}-]*$/u.test(value)

/** Rebuilt, as the stored line is written for Windows also where the chat's agent runs in the distro. */
function movedFolder(
  row: ChatRow,
  source: ChatSource,
  folder: AiVaultSessionMovedTo,
  platform: NodeJS.Platform
): AiVaultSessionMovedTo {
  const resumeCommand = commandInNewFolder(row, source, folder, platform)
  return { ...folder, ...(resumeCommand ? { resumeCommand } : {}) }
}

function commandInNewFolder(
  row: ChatRow,
  { filePath, codexHome = null }: ChatSource,
  to: AiVaultSessionMovedTo,
  nativePlatform: NodeJS.Platform
): string | null {
  if (
    !row.agent ||
    !row.sessionId ||
    !row.resumeCommand ||
    aiVaultResumeUsesOldFolder({ agent: row.agent, movedTo: to })
  ) {
    return null
  }
  const inDistro = Boolean(filePath && parseWslUncPath(filePath))
  const platform = inDistro ? 'linux' : nativePlatform
  if (
    platform === 'win32' &&
    ![to.cwd, codexHome ?? '', row.sessionId].every(isPlainInWindowsShells)
  ) {
    return null
  }
  const command = buildAiVaultResumeCommand({
    agent: row.agent,
    sessionId: row.sessionId,
    cwd: inDistro ? to.cwdInDistro : to.cwd,
    platform,
    codexHome: getAiVaultResumeCodexHome(codexHome, platform)
  })
  return row.agent === 'codex' ? codexResumeInCurrentFolder(command) : command
}

/** Codex would else ask whether to go back to the folder it saved. */
function codexResumeInCurrentFolder(command: string): string | null {
  const resumed = command.replace(
    /(^| )codex resume (?=\S+$)/,
    '$1codex resume -c tui.resume_cwd=current '
  )
  return resumed === command ? null : resumed
}
