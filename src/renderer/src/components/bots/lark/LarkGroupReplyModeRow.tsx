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
import { updateBot } from '@/lib/bot-catalog'
import { botLarkGroupReplyMode, type Bot } from '../../../../../shared/bot-types'
import {
  LARK_GROUP_REPLY_MODES,
  type LarkGroupReplyMode
} from '../../../../../shared/connector-bot-lark-contract'
import { botErrorMessage } from '../bot-presentation'
import { BotConnectorSection } from '../connectors/bot-connector-people'

export function LarkGroupReplyModeRow({ bot }: { bot: Bot }): React.JSX.Element {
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
    void updateBot(bot, { larkGroupReplyMode: choice })
      .catch((error: unknown) => {
        toast.error(botErrorMessage(error))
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
