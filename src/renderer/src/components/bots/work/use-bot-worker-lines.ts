import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  BotChatTreeRead,
  BotChatTreeWorker
} from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import {
  botWorkerTasks,
  type BotWorkerTaskOf
} from '../../../../../shared/bots/work/bot-worker-title'

/** What the worker lines under a bot's chats say, as `AttachedWorktreeCards` takes it. */
export type BotWorkerLines = {
  lineNotes: ReadonlyMap<string, string>
  lineTaskOf: BotWorkerTaskOf
}

export function useBotWorkerLines(
  notes: ReadonlyMap<string, BotChatTreeWorker['note']>,
  tasks: BotChatTreeRead['workspaceTasks'],
  botHostId: string
): BotWorkerLines {
  const t = useTranslate()
  return useMemo(() => {
    const lineNotes = new Map<string, string>()
    for (const [worktreeId, note] of notes) {
      lineNotes.set(
        worktreeId,
        note === 'handed-over'
          ? t('bots.chats.handedOverInline', 'handed over')
          : t('bots.chats.fromClosedChatInline', 'from closed chat')
      )
    }
    return { lineNotes, lineTaskOf: botWorkerTasks(tasks, botHostId) }
  }, [notes, tasks, botHostId, t])
}
