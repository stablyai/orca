import { useTranslate } from '@/i18n/use-translate'
import { Brain } from 'lucide-react'
import { botMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { useCardBot } from '@/lib/bot-catalog'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import {
  BOT_MEMORY_UPDATED_COPY as COPY,
  botMemoryUpdatedRows,
  botMemoryUpdatedSummary,
  type BotMemoryUpdatedNote,
  type BotMemoryUpdatedRow
} from '../../../../shared/bots/soul-memory/bot-memory-updated-note'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'

function ReceiptRow({ row }: { row: BotMemoryUpdatedRow }): React.JSX.Element {
  const t = useTranslate()
  const label = <span className="mr-2 text-xs text-chat-foreground-faint">{rowLabel(row, t)}</span>
  if (row.change === 'removed') {
    return (
      <p>
        {label}
        <s>{row.text}</s>
      </p>
    )
  }
  return (
    <p>
      {label}
      {row.change === 'noteChanged' ? (
        <span className="font-mono text-xs">{row.text}</span>
      ) : (
        row.text
      )}
    </p>
  )
}

function rowLabel(row: BotMemoryUpdatedRow, t: ReturnType<typeof useTranslate>): string {
  switch (row.change) {
    case 'added':
      return t('components.native-chat.memoryUpdated.added', COPY.added)
    case 'removed':
      return t('components.native-chat.memoryUpdated.removed', COPY.removed)
    case 'noteChanged':
      return t('components.native-chat.memoryUpdated.noteChanged', COPY.noteChanged)
  }
}

export function NativeChatMemoryUpdatedRow({
  note
}: {
  note: BotMemoryUpdatedNote
}): React.JSX.Element {
  const t = useTranslate()
  const summary = botMemoryUpdatedSummary(note, t)
  const canOpen = botMemberReason(useCardBot(note.botId).bot) === null
  return (
    <NativeChatEventRow
      icon={<Brain aria-hidden className="size-3.5" />}
      label={summary}
      clampDetails={false}
      hoverFill={false}
      details={
        <div className="space-y-2">
          {botMemoryUpdatedRows(note).map((row) => (
            <ReceiptRow key={`${row.change}:${row.key}`} row={row} />
          ))}
          {note.otherChanges > 0 ? (
            <p>{t('components.native-chat.memoryUpdated.indexChanged', COPY.indexChanged)}</p>
          ) : null}
          {canOpen ? (
            <button
              type="button"
              onClick={() => openBotSettings(note.botId, 'memory')}
              className="rounded-md text-xs text-chat-foreground-faint underline underline-offset-2 hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('components.native-chat.memoryUpdated.openMemory', COPY.openMemory)}
            </button>
          ) : null}
        </div>
      }
    >
      {summary}
    </NativeChatEventRow>
  )
}
