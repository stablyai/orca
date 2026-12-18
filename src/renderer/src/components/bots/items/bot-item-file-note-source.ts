// Files opened from a bot item keep that item as a "Send notes to" target so owner answers
// can wake the bot through item mail instead of only agent sessions.
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isPathInsideWorktree } from '../../../../../shared/terminal/links/terminal-links'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'

export type BotItemFileNoteSource = {
  botId: string
  hostId: ExecutionHostId
  itemUid: string
  title?: string
  botWorktreeId: string
  botWorktreePath: string
}

let activeSource: BotItemFileNoteSource | null = null

const sourcesByFile = new Map<string, BotItemFileNoteSource>()

function fileKey(worktreeId: string, filePath: string): string {
  return `${worktreeId}\0${filePath}`
}

/** While an item view is mounted, file opens under its bot folder inherit this source. */
export function setActiveBotItemFileNoteSource(source: BotItemFileNoteSource | null): void {
  activeSource = source
}

export function getActiveBotItemFileNoteSource(): BotItemFileNoteSource | null {
  return activeSource
}

export function rememberBotItemFileNoteSource(
  worktreeId: string,
  filePath: string,
  source: BotItemFileNoteSource
): void {
  sourcesByFile.set(fileKey(worktreeId, filePath), source)
}

export function lookupBotItemFileNoteSource(
  worktreeId: string,
  filePath: string
): BotItemFileNoteSource | null {
  return sourcesByFile.get(fileKey(worktreeId, filePath)) ?? null
}

/** Stamp a just-opened editor path when the active item owns the bot folder that contains it. */
export function inheritActiveBotItemFileNoteSource(
  worktreeId: string,
  filePath: string
): BotItemFileNoteSource | null {
  const source = activeSource
  if (!source) {
    return null
  }
  if (
    !isPathInsideWorktree(filePath, source.botWorktreePath, {
      foldUnicode: worktreeHostFoldsUnicodeSpellings(source.botWorktreeId, source.botWorktreePath)
    })
  ) {
    return null
  }
  rememberBotItemFileNoteSource(worktreeId || source.botWorktreeId, filePath, source)
  return source
}

/** Test helper: drop remembered sources between cases. */
export function clearBotItemFileNoteSourcesForTests(): void {
  activeSource = null
  sourcesByFile.clear()
}
