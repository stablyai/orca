import {
  AlertCircle,
  CheckCircle2,
  CircleDashed,
  FolderOpen,
  Loader2,
  RotateCcw,
  Trash2
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTabById } from '@/lib/bot-catalog'
import { botGroupTemplate } from '../../../../../shared/bots/bot-group-templates'
import type { BotGroupTeam } from '../../../../../shared/bots/bot-group-team-schema'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { botTeamTemplateName } from './bot-team-words'

function StepIcon({
  status
}: {
  status: 'pending' | 'created' | 'failed' | 'skipped'
}): React.JSX.Element {
  if (status === 'created') {
    return <CheckCircle2 className="size-4 shrink-0 text-status-success" />
  }
  if (status === 'failed') {
    return <AlertCircle className="size-4 shrink-0 text-destructive" />
  }
  return <CircleDashed className="size-4 shrink-0 text-muted-foreground" />
}

function statusLabel(
  status: BotGroupTeam['status'] | 'pending' | 'created' | 'failed' | 'skipped',
  t: ReturnType<typeof useTranslate>
): string {
  return t(`bots.teams.status.${status}`, status)
}

export function BotTeamProgress({
  team,
  groupAvailable,
  busy,
  error,
  onRetry,
  onOpenGroup,
  onRemove
}: {
  team: BotGroupTeam
  groupAvailable: boolean
  busy: boolean
  error: string | null
  onRetry: () => void
  onOpenGroup: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const template = botGroupTemplate(team.templateId, team.templateVersion)
  const templateName = template ? botTeamTemplateName(template, t) : team.templateId
  const canRetry = team.status !== 'ready'
  const shownError = error ?? team.lastError?.message
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-8 scrollbar-sleek">
      <div className="flex items-start gap-3 border-b border-border py-6">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-lg font-semibold text-foreground">{team.name}</h2>
            <Badge variant={team.status === 'failed' ? 'destructive' : 'referenceLabel'}>
              {statusLabel(team.status, t)}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('bots.teams.createdFrom', 'Created from {{template}}', { template: templateName })}
          </p>
        </div>
        {busy ? <Loader2 className="mt-1 size-4 animate-spin text-muted-foreground" /> : null}
      </div>

      <section className="mt-5">
        <h3 className="mb-2 text-xs font-medium text-muted-foreground">
          {t('bots.teams.progress.bots', 'Bots')}
        </h3>
        <div className="space-y-1.5">
          {team.members.map((member) => {
            const definition = template?.members.find((entry) => entry.key === member.key)
            const botId = member.botId
            const name = definition
              ? t(
                  `bots.teams.templates.${team.templateId}.members.${member.key}.name`,
                  definition.defaultName
                )
              : member.botName
            return (
              <div
                key={member.key}
                className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
              >
                <StepIcon status={member.status} />
                <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
                <span className="text-xs text-muted-foreground">
                  {statusLabel(member.status, t)}
                </span>
                {botId ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('bots.teams.progress.openBot', 'Open {{name}}', {
                      name: member.botName
                    })}
                    onClick={() =>
                      void openBotHomeTabById({
                        hostId: LOCAL_EXECUTION_HOST_ID,
                        id: botId
                      })
                    }
                  >
                    <FolderOpen />
                  </Button>
                ) : null}
              </div>
            )
          })}
        </div>
      </section>

      <section className="mt-5">
        <h3 className="mb-2 text-xs font-medium text-muted-foreground">
          {t('bots.teams.progress.group', 'Group')}
        </h3>
        <div className="flex items-center gap-2 rounded-md border border-border px-3 py-2">
          <StepIcon
            status={
              team.mainGroupId ? 'created' : team.lastError?.step === 'group' ? 'failed' : 'pending'
            }
          />
          <span className="min-w-0 flex-1 truncate text-sm">
            {t('bots.teams.progress.createGroup', 'Create group')}
          </span>
          <span className="text-xs text-muted-foreground">
            {statusLabel(
              team.mainGroupId
                ? 'created'
                : team.lastError?.step === 'group'
                  ? 'failed'
                  : 'pending',
              t
            )}
          </span>
          {groupAvailable ? (
            <Button variant="ghost" size="xs" onClick={onOpenGroup}>
              {t('bots.teams.progress.openMainRoom', 'Open main room')}
            </Button>
          ) : null}
        </div>
      </section>

      <section className="mt-5">
        <h3 className="mb-2 text-xs font-medium text-muted-foreground">
          {t('bots.teams.progress.rooms', 'Rooms')}
        </h3>
        <div className="space-y-1.5">
          {team.rooms.map((room, index) => {
            const definition = template?.rooms.find((entry) => entry.key === room.key)
            const fallback = index === 0 ? 'Main room' : room.key
            const name = definition
              ? t(`bots.teams.templates.${team.templateId}.rooms.${room.key}.name`, definition.name)
              : (room.name ?? fallback)
            return (
              <div
                key={room.key}
                className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
              >
                <StepIcon status={room.status} />
                <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
                <span className="text-xs text-muted-foreground">{statusLabel(room.status, t)}</span>
              </div>
            )
          })}
        </div>
      </section>

      {shownError ? (
        <div className="mt-5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {shownError}
        </div>
      ) : null}

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {canRetry ? (
          <Button size="sm" disabled={busy} onClick={onRetry}>
            <RotateCcw />
            {t('bots.teams.progress.retry', 'Retry missing steps')}
          </Button>
        ) : null}
        <Button variant="outline" size="sm" disabled={busy} onClick={onRemove}>
          <Trash2 />
          {t('bots.teams.remove', 'Remove team…')}
        </Button>
      </div>
    </div>
  )
}
