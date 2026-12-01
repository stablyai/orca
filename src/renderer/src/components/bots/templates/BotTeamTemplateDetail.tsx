import { AlertCircle, Loader2, MessagesSquare, UsersRound } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroupTemplate } from '../../../../../shared/bots/bot-group-templates'
import { BotTemplateMascot } from './BotTemplateMascot'
import {
  botTeamCategoryLabel,
  botTeamMemberName,
  botTeamMemberRole,
  botTeamMemberSource,
  botTeamRoomName,
  botTeamRoomPurpose,
  botTeamTemplateLine,
  botTeamTemplateName
} from './bot-team-words'

export function BotTeamTemplateDetail({
  template,
  teamName,
  suggestedName,
  resolvedTeamName,
  disabledMembers,
  busy,
  error,
  onNameChange,
  onMemberToggle,
  onCreate
}: {
  template: BotGroupTemplate
  teamName: string
  suggestedName: string
  resolvedTeamName: string
  disabledMembers: ReadonlySet<string>
  busy: boolean
  error: string | null
  onNameChange: (name: string) => void
  onMemberToggle: (key: string, enabled: boolean) => void
  onCreate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const enabledMembers = template.members.filter(
    (member) => member.required !== false || !disabledMembers.has(member.key)
  )
  const lead = template.members.find((member) => member.key === template.leadKey)
  const leadSource = lead ? botTeamMemberSource(lead) : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border px-6 pt-6 pb-5">
        <div className="flex items-center gap-3">
          {leadSource ? (
            <BotTemplateMascot template={leadSource} className="size-14 rounded-xl" />
          ) : (
            <span className="flex size-14 items-center justify-center rounded-xl bg-muted">
              <UsersRound className="size-6" />
            </span>
          )}
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold">{botTeamTemplateName(template, t)}</h2>
            <p className="text-xs text-muted-foreground">
              {botTeamCategoryLabel(template.category, t)}
            </p>
          </div>
        </div>
        <p className="mt-3 text-sm">{botTeamTemplateLine(template, t)}</p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge variant="referenceLabel">
            {t('bots.teams.botCount', '{{count}} bots', { count: enabledMembers.length })}
          </Badge>
          <Badge variant="referenceLabel">{t('bots.teams.groupCount', '1 group')}</Badge>
          <Badge variant="referenceLabel">
            {t('bots.teams.roomCount', '{{count}} rooms', {
              count: template.rooms.length
            })}
          </Badge>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 scrollbar-sleek">
        <section className="mt-5">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">
            {t('bots.teams.members', 'Members')}
          </h3>
          <div className="space-y-2">
            {template.members.map((member) => {
              const source = botTeamMemberSource(member)
              const required = member.required !== false
              const enabled = required || !disabledMembers.has(member.key)
              return (
                <div
                  key={member.key}
                  className="flex items-start gap-2.5 rounded-md border border-border p-3"
                >
                  {source ? (
                    <BotTemplateMascot template={source} className="size-8 shrink-0 rounded-lg" />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium">
                        {botTeamMemberName(template, member, t)}
                      </span>
                      {member.key === template.leadKey ? (
                        <Badge variant="secondary">{t('bots.teams.lead', 'Lead')}</Badge>
                      ) : null}
                      <Badge variant="referenceLabel">
                        {required
                          ? t('bots.teams.required', 'Required')
                          : t('bots.teams.optional', 'Optional')}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      {botTeamMemberRole(template, member, t)}
                    </p>
                  </div>
                  {required ? (
                    <Switch
                      checked
                      disabled
                      aria-label={t('bots.teams.requiredMember', '{{name}} is required', {
                        name: botTeamMemberName(template, member, t)
                      })}
                    />
                  ) : (
                    <Switch
                      checked={enabled}
                      aria-label={t('bots.teams.toggleMember', 'Include {{name}}', {
                        name: botTeamMemberName(template, member, t)
                      })}
                      onCheckedChange={(checked) => onMemberToggle(member.key, checked)}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </section>

        <section className="mt-5">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">
            {t('bots.teams.rooms', 'Rooms')}
          </h3>
          <div className="space-y-1.5">
            {template.rooms.map((room) => (
              <div
                key={room.key}
                className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
              >
                <MessagesSquare className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    {botTeamRoomName(template, room, t)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {botTeamRoomPurpose(template, room, t)}
                  </span>
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {t(
              'bots.teams.sameMembers',
              'Every room starts with the same members. Per-room rosters come later.'
            )}
          </p>
        </section>

        <label className="mt-5 block text-xs font-medium text-muted-foreground">
          {t('bots.teams.name', 'Team name')}
          <Input
            className="mt-1.5"
            value={teamName}
            placeholder={suggestedName}
            onChange={(event) => onNameChange(event.target.value)}
          />
        </label>

        {error ? (
          <div className="mt-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        <Button className="mt-5 w-full" disabled={busy || !resolvedTeamName} onClick={onCreate}>
          {busy ? <Loader2 className="animate-spin" /> : <UsersRound />}
          {busy
            ? t('bots.teams.creating', 'Creating team…')
            : t('bots.teams.create', 'Create team')}
        </Button>
      </div>
    </div>
  )
}
