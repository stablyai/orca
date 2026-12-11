// The Bots section's Orca Cloud bots: one row per cloud bot under the computer bots, each opening
// its page, with what it needs from you and whether it's at work. Orca Cloud is just the host they
// run on, marked like a paired server's bot. Nothing shows with the flags off or without cloud bots.
import React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { WORKTREE_CARD_SURFACE_CLASS_NAME } from '@/components/sidebar/workspace-card/surface/worktree-card-surface'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ORCA_CLOUD_LABEL } from '@/components/new-workspace/run-target/run-target-options'
import { CarriedBotAvatar } from '../bots/BotAvatar'
import { BotRowHostIcon } from '../bots/BotRow'
import { openCloudBotPage } from './cloud-bot-page-open'
import type { CloudBotSidebarRow } from './cloud-bots-sidebar-model'
import type { CloudBotsSidebar } from './use-cloud-bots-sidebar'

export { useCloudBotsSidebar } from './use-cloud-bots-sidebar'

function rowLine(row: CloudBotSidebarRow, t: Translate): string {
  if (row.status === 'draft') {
    return t('cloudBots.sidebar.draft', 'Setup not finished')
  }
  if (row.status === 'paused') {
    return row.pauseReason === 'agent_login_needed'
      ? t('cloudBots.sidebar.pausedAgentLogin', 'Paused: needs an agent login')
      : row.pauseReason === 'setup_required'
        ? t('cloudBots.sidebar.pausedSetup', 'Paused: setup checks')
        : t('cloudBots.sidebar.paused', 'Paused')
  }
  if (row.status === 'off') {
    return t('cloudBots.sidebar.off', 'Turned off')
  }
  return row.working
    ? t('cloudBots.sidebar.working', 'Working')
    : t('cloudBots.sidebar.idle', 'Ready')
}

function CloudBotSidebarRowView({ row }: { row: CloudBotSidebarRow }): React.JSX.Element {
  const t = useTranslate()
  const open = (): void => openCloudBotPage({ botId: row.botId, view: 'runs' })
  return (
    <div
      role="button"
      tabIndex={0}
      data-worktree-card-surface="true"
      className={cn(
        WORKTREE_CARD_SURFACE_CLASS_NAME,
        'worktree-sidebar-card-hover flex items-center gap-2 pt-1.25 pb-1.25 pl-1.25',
        row.status !== 'enabled' && 'opacity-60'
      )}
      onClick={open}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) {
          return
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          open()
        }
      }}
    >
      <CarriedBotAvatar
        name={row.name}
        avatar={row.avatarRef}
        className="size-8 shrink-0 rounded-md text-sm"
      />
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="truncate text-[13px] leading-5">{row.name}</span>
        <span className="flex min-w-0 items-center gap-1 text-xs leading-4 text-muted-foreground">
          <BotRowHostIcon label={ORCA_CLOUD_LABEL} />
          {row.working && row.status === 'enabled' ? (
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-success" />
          ) : null}
          <span className="truncate">{rowLine(row, t)}</span>
        </span>
      </span>
      {row.needsYou > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mr-1 shrink-0"
          aria-label={t('cloudBots.sidebar.needsYouLabel', '{{count}} items need you', {
            count: row.needsYou,
            defaultValue_one: '{{count}} item needs you'
          })}
          onClick={(event) => {
            event.stopPropagation()
            openCloudBotPage({ botId: row.botId, view: 'needs-you' })
          }}
        >
          <Badge variant="statusWarning">{row.needsYou}</Badge>
        </Button>
      ) : null}
    </div>
  )
}

export function CloudBotsSidebarGroup({
  sidebar
}: {
  sidebar: CloudBotsSidebar
}): React.JSX.Element | null {
  const t = useTranslate()
  if (
    sidebar.state === 'off' ||
    sidebar.state === 'folded' ||
    (sidebar.state === 'ready' && sidebar.rows.length === 0)
  ) {
    return null
  }
  return (
    <section
      aria-label={t('cloudBots.sidebar.group', 'Orca Cloud bots')}
      className="flex flex-col gap-1 pt-1"
    >
      {sidebar.state === 'loading' ? (
        <div className="flex flex-col gap-1.5 px-1.5">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : sidebar.state === 'error' ? (
        <div className="flex items-center gap-2 px-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {t('cloudBots.sidebar.loadFailed', 'Couldn’t load cloud bots.')}
          </span>
          <Button type="button" variant="ghost" size="xs" onClick={sidebar.reload}>
            {t('cloudBots.retry', 'Retry')}
          </Button>
        </div>
      ) : (
        sidebar.rows.map((row) => <CloudBotSidebarRowView key={row.botId} row={row} />)
      )}
    </section>
  )
}
