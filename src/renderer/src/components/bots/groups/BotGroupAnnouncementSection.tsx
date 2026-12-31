import type { BotGroup } from '#shared/bots/groups/bot-group'
import { BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH } from '#shared/bots/groups/bot-group-announcement'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'

export function BotGroupAnnouncementSection({
  group,
  hostTakesAnnouncement,
  saving,
  value,
  onChange
}: {
  group: BotGroup
  hostTakesAnnouncement: boolean
  saving: boolean
  value: string
  onChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useBotComputerLabel(group.hostId)
  return hostTakesAnnouncement ? (
    <BotGroupAnnouncementField value={value} disabled={saving} onChange={onChange} />
  ) : (
    <p className="text-xs text-muted-foreground">
      {t('bots.new.hostUpdate', 'Update Orca on {{host}}', {
        host: hostLabel ?? t('bots.items.comment.thisServer', 'This server')
      })}
    </p>
  )
}

function BotGroupAnnouncementField({
  value,
  disabled,
  onChange
}: {
  value: string
  disabled: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="bot-group-announcement">
          {t('bots.panel.contextInstructions', 'Instructions')}
        </Label>
        <span className="text-xs text-muted-foreground tabular-nums">
          {value.length} / {BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH}
        </span>
      </div>
      <Textarea
        id="bot-group-announcement"
        rows={5}
        value={value}
        maxLength={BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}
