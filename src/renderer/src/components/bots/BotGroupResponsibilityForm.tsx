import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import {
  BOT_GROUP_TOPIC_MAX_LENGTH,
  type BotGroup
} from '../../../../shared/bots/bot-group-record-schema'

export function BotGroupResponsibilityForm({
  bots,
  settings,
  saving,
  onSave,
  onCancel
}: {
  bots: readonly Pick<Bot, 'id' | 'name'>[]
  settings: BotGroup['responsibility']
  saving: boolean
  onSave: (settings: NonNullable<BotGroup['responsibility']>) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const fallbackLabel = useId()
  const topicHelp = useId()
  return (
    <form
      className="flex min-h-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        const topics = bots.flatMap(({ id }) => {
          const text = String(fields.get(`topics:${id}`) ?? '').trim()
          return text ? [{ botId: id, text }] : []
        })
        const fallbackBotId = bots.find(({ id }) => fields.get('fallback') === `bot:${id}`)?.id
        onSave({ topics, ...(fallbackBotId ? { fallbackBotId } : {}) })
      }}
    >
      <div className="space-y-1 px-2 py-1">
        <div className="text-xs font-semibold text-muted-foreground">
          {t('bots.groups.byResponsibility', 'By responsibility')}
        </div>
        <p id={topicHelp} className="text-xs text-muted-foreground">
          {t(
            'bots.groups.topicHelp',
            'Enter comma-separated words or phrases for each bot on this host.'
          )}
        </p>
      </div>
      <div className="popover-scroll-content scrollbar-sleek space-y-2 px-2">
        {bots.map((bot) => (
          <label key={bot.id} className="grid gap-1 text-xs">
            <span>{bot.name}</span>
            <Input
              name={`topics:${bot.id}`}
              maxLength={BOT_GROUP_TOPIC_MAX_LENGTH}
              aria-describedby={topicHelp}
              defaultValue={settings?.topics.find(({ botId }) => botId === bot.id)?.text}
              placeholder={t('bots.groups.topics', 'Topics')}
            />
          </label>
        ))}
      </div>
      <div className="grid gap-1 px-2 text-xs">
        <span id={fallbackLabel}>
          {t('bots.groups.responsibilityFallback', 'If no available bot matches uniquely')}
        </span>
        <Select
          name="fallback"
          defaultValue={settings?.fallbackBotId ? `bot:${settings.fallbackBotId}` : 'mention'}
        >
          <SelectTrigger aria-labelledby={fallbackLabel} size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="mention">
              {t('bots.groups.mentionToChoose', 'Mention a bot')}
            </SelectItem>
            {bots.map((bot) => (
              <SelectItem key={bot.id} value={`bot:${bot.id}`}>
                {bot.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex justify-end gap-2 px-2 py-1">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          {t('bots.groups.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? t('bots.groups.saving', 'Saving…') : t('bots.groups.save', 'Save')}
        </Button>
      </div>
    </form>
  )
}
