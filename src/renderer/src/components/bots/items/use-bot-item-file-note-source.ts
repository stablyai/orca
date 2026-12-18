import { useEffect } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { setActiveBotItemFileNoteSource } from './bot-item-file-note-source'

/** While this item view is mounted, file opens under its bot folder inherit notes-send provenance. */
export function useBotItemFileNoteSource(
  bot: Pick<Bot, 'id' | 'hostId'>,
  item: Pick<BotItem, 'uid' | 'title'>,
  runtimeContext: { worktreeId: string; worktreePath: string } | undefined
): void {
  useEffect(() => {
    if (!runtimeContext) {
      setActiveBotItemFileNoteSource(null)
      return
    }
    setActiveBotItemFileNoteSource({
      botId: bot.id,
      hostId: bot.hostId,
      itemUid: item.uid,
      ...(item.title ? { title: item.title } : {}),
      botWorktreeId: runtimeContext.worktreeId,
      botWorktreePath: runtimeContext.worktreePath
    })
    return () => setActiveBotItemFileNoteSource(null)
  }, [bot.id, bot.hostId, item.uid, item.title, runtimeContext])
}
