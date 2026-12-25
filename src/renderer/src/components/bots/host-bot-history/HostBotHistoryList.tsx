// A gone fleet host's bots as the coordinator kept them: each bot's purpose, automations and recent
// runs, read-only, with Move to and Delete.
import React, { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { tuiAgentDisplayName } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  hostBotCopyRunOutcome,
  type HostBotCopy,
  type HostBotCopyHost,
  type HostBotCopyRun
} from '../../../../../shared/bots/host-bot-copy'
import { BotFoldChevron } from '../sidebar/BotFoldChevron'

const CATEGORY_LABEL = 'text-2xs font-semibold uppercase tracking-wider text-muted-foreground'

/** Where a bot can be made again: this computer (`to` null) or a fleet host by name. */
export type HostBotMoveTarget = { to: string | null; label: string }

export type HostBotHistoryActions = {
  movePlaces: readonly HostBotMoveTarget[]
  /** The bot being moved or deleted now; its actions are off meanwhile. */
  busyBotKey: string | null
  onMove: (copy: HostBotCopy, target: HostBotMoveTarget) => void
  onDelete: (copy: HostBotCopy) => void
}

export function hostBotCopyKey(copy: Pick<HostBotCopy, 'environmentId' | 'botId'>): string {
  return `${copy.environmentId}:${copy.botId}`
}

const WHEN_FORMAT: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
}

function formatWhen(at: number, intlLocale: string): string {
  return at > 0 ? uiDateTimeFormat(WHEN_FORMAT, intlLocale).format(at) : ''
}

function runOutcomeLabel(run: HostBotCopyRun, t: Translate): string {
  switch (hostBotCopyRunOutcome(run.status)) {
    case 'done':
      return t('bots.hostHistory.runDone', 'Done')
    case 'failed':
      return t('bots.hostHistory.runFailed', 'Failed')
    case 'skipped':
      return t('bots.hostHistory.runSkipped', 'Skipped')
    case 'unfinished':
      return t('bots.hostHistory.runUnfinished', 'Didn’t finish')
  }
}

function HostBotRunRow({ run, t }: { run: HostBotCopyRun; t: Translate }): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const failed = hostBotCopyRunOutcome(run.status) === 'failed'
  const detail = run.summary ?? run.error
  return (
    <li className="flex flex-col gap-0.5 py-1.5">
      <div className="flex min-w-0 items-baseline gap-2 text-[13px]">
        <span className={failed ? 'shrink-0 text-destructive' : 'shrink-0 text-muted-foreground'}>
          {runOutcomeLabel(run, t)}
        </span>
        <span className="min-w-0 flex-1 truncate">{run.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatWhen(run.at, intlLocale)}
        </span>
      </div>
      {detail ? (
        <p className="line-clamp-3 text-xs whitespace-pre-line text-muted-foreground">{detail}</p>
      ) : null}
    </li>
  )
}

function HostBotCopyRow({
  copy,
  actions,
  defaultOpen
}: {
  copy: HostBotCopy
  actions: HostBotHistoryActions
  defaultOpen: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [open, setOpen] = useState(defaultOpen)
  const { definition } = copy
  const busy = actions.busyBotKey === hostBotCopyKey(copy)
  const agent = tuiAgentDisplayName(definition.agent) ?? definition.agent
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <li className="rounded-md border border-border">
        <div className="flex items-center gap-1 pr-1">
          <CollapsibleTrigger variant="summary" className="min-w-0 flex-1">
            <BotFoldChevron open={open} className="size-3.5" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-foreground">
                {definition.name}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {copy.runs.length > 0
                  ? t('bots.hostHistory.botLineLastRun', '{{agent}} · last run {{when}}', {
                      agent,
                      when: formatWhen(copy.runs[0].at, intlLocale)
                    })
                  : agent}
              </span>
            </span>
          </CollapsibleTrigger>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={busy || actions.busyBotKey !== null}
                aria-label={t('bots.hostHistory.actions', 'Actions for {{bot}}', {
                  bot: definition.name
                })}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={4}>
              <DropdownMenuLabel>{t('bots.hostHistory.moveTo', 'Move to')}</DropdownMenuLabel>
              {actions.movePlaces.map((place) => (
                <DropdownMenuItem
                  key={place.to ?? 'here'}
                  onSelect={() => actions.onMove(copy, place)}
                >
                  {place.label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => actions.onDelete(copy)}>
                {t('bots.hostHistory.delete', 'Delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <CollapsibleContent>
          <div className="flex flex-col gap-3 border-t border-border px-3 py-2.5">
            {definition.specialty ? <p className="text-[13px]">{definition.specialty}</p> : null}
            {definition.automations.length > 0 ? (
              <section className="flex flex-col gap-1">
                <h4 className={CATEGORY_LABEL}>
                  {t('bots.hostHistory.automations', 'Automations')}
                </h4>
                <ul className="flex flex-col gap-0.5">
                  {definition.automations.map((automation) => (
                    <li key={automation.id} className="flex min-w-0 gap-2 text-[13px]">
                      <span className="min-w-0 flex-1 truncate">{automation.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {automation.rrule === null
                          ? t('bots.hostHistory.onEvents', 'On events')
                          : automation.enabled
                            ? t('bots.hostHistory.scheduled', 'Scheduled')
                            : t('bots.hostHistory.off', 'Off')}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section className="flex flex-col gap-0.5">
              <h4 className={CATEGORY_LABEL}>{t('bots.hostHistory.runs', 'Recent runs')}</h4>
              {copy.runs.length > 0 ? (
                <ul className="flex flex-col divide-y divide-border">
                  {copy.runs.map((run) => (
                    <HostBotRunRow key={run.id} run={run} t={t} />
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {copy.complete
                    ? t('bots.hostHistory.noRuns', 'No runs were kept.')
                    : t(
                        'bots.hostHistory.olderHost',
                        'This host’s Orca was too old to share its runs.'
                      )}
                </p>
              )}
            </section>
          </div>
        </CollapsibleContent>
      </li>
    </Collapsible>
  )
}

export function HostBotHistoryList({
  hosts,
  actions
}: {
  hosts: readonly HostBotCopyHost[]
  actions: HostBotHistoryActions
}): React.JSX.Element {
  const t = useTranslate()
  const single = hosts.length === 1 && hosts[0].bots.length === 1
  // Kept copies, grouped by the gone host they came from.
  const groups = hosts.map((kept) => ({
    key: kept.environmentId,
    title: kept.gone
      ? t('bots.hostHistory.hostGone', '{{host}} · removed', { host: kept.hostName })
      : t('bots.hostHistory.hostAway', '{{host}} · can’t reach', { host: kept.hostName }),
    bots: kept.bots
  }))
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <section key={group.key} className="flex flex-col gap-1.5">
          <h3 className={CATEGORY_LABEL}>{group.title}</h3>
          <ul className="flex flex-col gap-1.5">
            {group.bots.map((copy) => (
              <HostBotCopyRow key={copy.botId} copy={copy} actions={actions} defaultOpen={single} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
