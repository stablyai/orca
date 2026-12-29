import React, { useState } from 'react'
import { toast } from 'sonner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { publishBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import { callBotRpc } from '@/lib/bot-hosts'
import { botLarkGroupReplyMode, type Bot } from '../../../../../shared/bot-types'
import {
  LARK_GROUP_REPLY_MODES,
  type LarkGroupReplyMode
} from '../../../../../shared/connector-bot-lark-contract'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { BotConnectorSection } from '../connectors/bot-connector-people'

export const isMainChatGroupReplyMode = (bot: Pick<Bot, 'larkGroupReplyMode'>): boolean =>
  botLarkGroupReplyMode(bot) === 'main_chat'

function readSavedGroupReplyMode(reply: unknown): LarkGroupReplyMode | undefined {
  if (typeof reply !== 'object' || reply === null || !('bot' in reply)) {
    return undefined
  }
  const saved = reply.bot
  if (typeof saved !== 'object' || saved === null || !('larkGroupReplyMode' in saved)) {
    return undefined
  }
  return LARK_GROUP_REPLY_MODES.find((entry) => entry === saved.larkGroupReplyMode)
}

/** Saves group reply mode without optimistic catalog mutation so failed save + failed refresh never shows an unsaved mode. */
export async function saveLarkGroupReplyMode(bot: Bot, choice: LarkGroupReplyMode): Promise<void> {
  const endUpdate = beginBotHostUpdate(bot.hostId)
  try {
    const reply: unknown = await callBotRpc(bot, 'bots.update', {
      botId: bot.id,
      updates: { larkGroupReplyMode: choice }
    })
    const persisted = readSavedGroupReplyMode(reply)
    publishBots(
      readHostBots(bot.hostId).map((entry) => {
        if (entry.id !== bot.id) {
          return entry
        }
        if (persisted === undefined) {
          const { larkGroupReplyMode: _removed, ...rest } = entry
          return rest
        }
        return { ...entry, larkGroupReplyMode: persisted }
      }),
      undefined,
      bot.hostId
    )
  } finally {
    await endUpdate()
  }
}

export function LarkGroupReplyModeRow({
  bot,
  formatError = errorMessage
}: {
  bot: Bot
  formatError?: (error: unknown) => string
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const mode = botLarkGroupReplyMode(bot)
  const label = t('bots.lark.connection.groupReplyModeLabel', 'New @mentions')

  const optionLabel = (choice: LarkGroupReplyMode): string =>
    choice === 'main_chat'
      ? t('bots.lark.connection.groupReplyModeMainChat', 'Reply in main chat')
      : t('bots.lark.connection.groupReplyModeThread', 'Reply in thread')

  const handleChange = (next: string): void => {
    const choice = LARK_GROUP_REPLY_MODES.find((entry) => entry === next)
    if (!choice || choice === mode) {
      return
    }
    setSaving(true)
    void saveLarkGroupReplyMode(bot, choice)
      .catch((error: unknown) => {
        toast.error(formatError(error))
      })
      .finally(() => setSaving(false))
  }

  return (
    <BotConnectorSection title={t('bots.lark.connection.groupRepliesTitle', 'Group replies')}>
      <div className="mb-3 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">{label}</span>
          <Select value={mode} disabled={saving} onValueChange={handleChange}>
            <SelectTrigger size="xs" aria-label={label}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LARK_GROUP_REPLY_MODES.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {optionLabel(choice)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {t(
            'bots.lark.connection.groupReplyModeHelp',
            'Applies to new @mentions in group main chats. Replies inside existing threads stay in their thread.'
          )}
        </p>
      </div>
    </BotConnectorSection>
  )
}
