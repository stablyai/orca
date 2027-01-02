import type { BotGroup } from '#shared/bots/groups/bot-group'
import { BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH } from '#shared/bots/groups/bot-group-announcement'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useBotHostVerified } from '@/lib/bot-host-status'
import { useTranslate } from '@/i18n/use-translate'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import { botGroupAnnouncementHostMode } from './bot-group-update-payload'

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
  const hostVerified = useBotHostVerified(group.hostId)
  const hostLabel = useBotComputerLabel(group.hostId)
  const mode = botGroupAnnouncementHostMode(hostVerified, hostTakesAnnouncement)
  if (mode === 'editable') {
    return <BotGroupAnnouncementField value={value} disabled={saving} onChange={onChange} />
  }
  if (mode === 'checking') {
    return (
      <div role="status" aria-busy="true" className="flex h-24 items-center justify-center">
        <span className="sr-only">{t('common.loading', 'Loading…')}</span>
        <LoadingSpinner className="size-4" />
      </div>
    )
  }
  return (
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
