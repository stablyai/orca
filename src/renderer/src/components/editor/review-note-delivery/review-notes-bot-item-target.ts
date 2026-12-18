import type { OpenFileSourceBotItem } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import {
  lookupBotItemFileNoteSource,
  type BotItemFileNoteSource
} from '@/components/bots/items/bot-item-file-note-source'
import { commentOnBotItem } from '@/components/bots/items/use-bot-items'
import type { ActiveAgentNotesSendResult } from '@/lib/agent-session/messaging/terminal/active-agent-note-send-result'

export type NotesSendBotItemTarget = {
  botId: string
  hostId: BotItemFileNoteSource['hostId']
  itemUid: string
  title?: string
}

function toTarget(
  source: OpenFileSourceBotItem | BotItemFileNoteSource | null | undefined
): NotesSendBotItemTarget | null {
  if (!source) {
    return null
  }
  return {
    botId: source.botId,
    hostId: source.hostId,
    itemUid: source.itemUid,
    ...(source.title ? { title: source.title } : {})
  }
}

/** Prefer the open tab's stamp; fall back to the path registry from the open gesture. */
export function resolveNotesSendBotItemTarget(
  worktreeId: string,
  filePath: string | undefined
): NotesSendBotItemTarget | null {
  if (!filePath) {
    return null
  }
  const open = useAppStore
    .getState()
    .openFiles.find((file) => file.worktreeId === worktreeId && file.filePath === filePath)
  return (
    toTarget(open?.sourceBotItem) ?? toTarget(lookupBotItemFileNoteSource(worktreeId, filePath))
  )
}

/** Post the formatted notes as a plain owner comment so item mail wakes the bot. */
export async function sendNotesToBotItem(
  target: NotesSendBotItemTarget,
  prompt: string
): Promise<ActiveAgentNotesSendResult> {
  const text = prompt.trim()
  if (!text) {
    return { status: 'empty', code: 'empty' }
  }
  try {
    await commentOnBotItem(
      { id: target.botId, hostId: target.hostId },
      target.itemUid,
      text,
      [],
      undefined,
      undefined,
      true
    )
    return { status: 'sent' }
  } catch (error) {
    console.error('Failed to send notes to bot item:', error)
    return { status: 'status-unavailable', code: 'runtime-unverifiable' }
  }
}
