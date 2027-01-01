// The one page a view-only person opens for a bot: read-only, drawn from what its owner's computer
// answered. A part the owner left off isn't in that answer, so nothing here hides one.
import { useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react'
import { CirclePause, Eye, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { nativeChatPermissionModeLabel } from '@/lib/agent-session/options/native-chat-permission-mode-labels'
import { cn } from '@/lib/class-names'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '#shared/bot-types'
import {
  BOT_SHARE_PAGE_DONE_DAYS,
  BOT_SHARE_PAGE_STATUSES,
  type BotSharePage,
  type BotSharePageService,
  type BotSharePageStatus
} from '#shared/bots/sharing/bot-share-page'
import { BotAvatar } from '../avatars/BotAvatar'
import { BOT_CONNECTORS } from '../connectors/bot-connectors'
import { BotItemStatusIcon } from '../items/status/BotItemStatusIcon'
import {
  useBotSharePage,
  type BotSharePageRead,
  type BotSharePageTrouble
} from './use-bot-share-page'

export function ViewOnlyBotPage({ bot }: { bot: Bot }): React.JSX.Element {
  const read = useBotSharePage(bot)
  const sharedBy = useSharedBotHostOf(bot.hostId)?.ownerName ?? null
  return <ViewOnlyBotPageView bot={bot} sharedBy={sharedBy} {...read} />
}

export function ViewOnlyBotPageView({
  bot,
  sharedBy,
  page,
  trouble,
  reading,
  refresh
}: BotSharePageRead & {
  bot: Bot
  /** Who shared it, as this account's share list names them; null once the share is gone. */
  sharedBy: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const scrollerRef = useRef<HTMLDivElement>(null)
  // Arrow keys, Space and Page Down scroll only what has focus.
  useEffect(() => scrollerRef.current?.focus({ preventScroll: true }), [])
  const focusScroller = useCallback(() => scrollerRef.current?.focus({ preventScroll: true }), [])
  const owner = page?.ownerName ?? sharedBy
  // Access taken back shows nothing that was read before.
  const shown = trouble === 'removed' ? null : page
  return (
    <div role="region" aria-label={bot.name} className="flex min-h-0 flex-1 flex-col">
      <PageBar
        canRefresh={trouble === null || trouble === 'failed'}
        reading={reading}
        refresh={refresh}
      />
      <div
        ref={scrollerRef}
        tabIndex={0}
        className="scrollbar-sleek @container min-h-0 flex-1 overflow-y-auto focus-visible:outline-none"
      >
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-8">
          <header className="flex min-w-0 items-center gap-4">
            <BotAvatar
              bot={shown ? pictured(bot, shown) : bot}
              size="large"
              className="size-14 rounded-xl text-2xl"
            />
            <div className="min-w-0">
              <h1 className="truncate text-xl font-semibold">{shown?.name ?? bot.name}</h1>
              {owner && trouble !== 'removed' ? (
                <p className="truncate text-sm text-muted-foreground">
                  {t('bots.share.sharedBy', 'Shared by {{name}}', { name: owner })}
                </p>
              ) : null}
            </div>
          </header>
          {trouble ? (
            <PageTrouble
              trouble={trouble}
              stale={shown !== null}
              reading={reading}
              retry={refresh}
              focusScroller={focusScroller}
            />
          ) : shown ? null : (
            <DelayedLoadingStatus label={t('common.loading', 'Loading…')} />
          )}
          {shown ? <PageBody page={shown} /> : null}
        </div>
      </div>
    </div>
  )
}

const pictured = (bot: Bot, page: BotSharePage) => ({
  id: bot.id,
  hostId: bot.hostId,
  name: page.name,
  avatar: page.avatar,
  avatarColor: page.avatarColor,
  avatarOutfit: page.avatarOutfit
})

/** The page's top row, under the title bar that every full page has. */
function PageBar({
  canRefresh,
  reading,
  refresh
}: {
  canRefresh: boolean
  reading: boolean
  refresh: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.viewOnly.refresh', 'Refresh')
  return (
    <div className="flex h-(--app-header-height) shrink-0 items-center gap-1.5 pr-1.5 pl-3 text-xs text-muted-foreground">
      <Eye className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{t('bots.viewOnly.label', 'View only')}</span>
      {canRefresh ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={label}
              // Not `disabled`: the pressed button keeps focus while the page is read.
              aria-disabled={reading || undefined}
              onClick={reading ? undefined : refresh}
            >
              <RefreshCw className={cn('size-3.5', reading && 'animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  )
}

function troubleText(t: Translate, trouble: Exclude<BotSharePageTrouble, null>): string {
  switch (trouble) {
    case 'removed':
      return t('bots.viewOnly.removed', 'This agent is no longer shared with you.')
    case 'connecting':
      return t('bots.viewOnly.connecting', 'Connecting to the owner’s computer…')
    case 'full':
      return t(
        'bots.viewOnly.hostFull',
        'The owner’s computer has as many connections as it takes. Try again later.'
      )
    case 'offline':
      return t(
        'bots.viewOnly.offline',
        'The owner’s computer is offline. This page loads when it’s back.'
      )
    case 'failed':
      return t('bots.viewOnly.failed', 'Couldn’t load this page.')
  }
}

function PageTrouble({
  trouble,
  stale,
  reading,
  retry,
  focusScroller
}: {
  trouble: Exclude<BotSharePageTrouble, null>
  /** What was read before still shows under it. */
  stale: boolean
  reading: boolean
  retry: () => void
  focusScroller: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5 text-sm text-muted-foreground"
    >
      <p className="min-w-0 flex-1">
        {troubleText(t, trouble)}
        {stale ? ` ${t('bots.viewOnly.stale', 'Showing what was last loaded.')}` : null}
      </p>
      {trouble === 'failed' ? (
        <RetryButton reading={reading} retry={retry} focusScroller={focusScroller} />
      ) : null}
    </div>
  )
}

function RetryButton({
  reading,
  retry,
  focusScroller
}: {
  reading: boolean
  retry: () => void
  focusScroller: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const buttonRef = useRef<HTMLButtonElement>(null)
  // Layout cleanup runs before the button leaves the DOM, which would drop its focus to the body.
  useLayoutEffect(() => {
    const button = buttonRef.current
    return () => {
      if (button && document.activeElement === button) {
        focusScroller()
      }
    }
  }, [focusScroller])
  return (
    <Button
      ref={buttonRef}
      variant="outline"
      size="sm"
      aria-disabled={reading || undefined}
      onClick={reading ? undefined : retry}
    >
      {t('bots.viewOnly.retry', 'Try again')}
    </Button>
  )
}

function PageBody({ page }: { page: BotSharePage }): React.JSX.Element {
  const t = useTranslate()
  const quiet = BOT_SHARE_PAGE_STATUSES.every((status) => page.counts[status] === 0)
  return (
    <>
      {page.paused ? (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <CirclePause className="size-4 shrink-0" aria-hidden />
          {t('bots.row.paused', 'Paused')}
        </p>
      ) : null}
      {page.purpose ? (
        <p className="text-sm wrap-anywhere whitespace-pre-line">{page.purpose}</p>
      ) : null}
      <Section title={t('bots.viewOnly.work', 'Work')}>
        <dl className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
          {BOT_SHARE_PAGE_STATUSES.map((status) => (
            <div key={status} className="rounded-lg border border-border px-3 py-2.5">
              <dt className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <BotItemStatusIcon status={status} />
                <span className="min-w-0 wrap-anywhere">{statusLabel(t, status)}</span>
              </dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">{page.counts[status]}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">
          {quiet
            ? t(
                'bots.viewOnly.noWork',
                'Nothing in progress, and nothing done in the last {{days}} days.',
                { days: BOT_SHARE_PAGE_DONE_DAYS }
              )
            : t('bots.viewOnly.doneWindow', 'Done counts the last {{days}} days.', {
                days: BOT_SHARE_PAGE_DONE_DAYS
              })}
        </p>
      </Section>
      {/* Planned items are not on this page, so an empty list does not mean there are none. */}
      {page.itemTitles?.length ? (
        <Section title={t('bots.viewOnly.openItems', 'Open items')}>
          <Lines
            lines={page.itemTitles.map(({ title, status }) => ({
              text: title,
              mark: (
                <span role="img" aria-label={statusLabel(t, status)} className="flex shrink-0">
                  <BotItemStatusIcon status={status} />
                </span>
              )
            }))}
          />
        </Section>
      ) : null}
      {page.automations ? (
        <Section title={t('bots.viewOnly.automations', 'Automations')}>
          <Lines
            empty={t('bots.viewOnly.noAutomations', 'No automations are on.')}
            lines={page.automations.map((text) => ({ text }))}
          />
        </Section>
      ) : null}
      {page.access ? <AccessSection access={page.access} /> : null}
    </>
  )
}

function AccessSection({
  access
}: {
  access: NonNullable<BotSharePage['access']>
}): React.JSX.Element {
  const t = useTranslate()
  const none = t('bots.viewOnly.none', 'None')
  const rows = [
    {
      name: t('bots.viewOnly.services', 'Connected services'),
      value: access.services.map((service) => serviceName(t, service)).join(', ') || none
    },
    {
      name: t('components.native-chat.composer.permissions', 'Permissions'),
      value: access.permissionMode
        ? nativeChatPermissionModeLabel(access.permissionMode, t)
        : t('bots.viewOnly.permissionDefault', 'Agent default')
    },
    {
      name: t('bots.settingsView.whoCanAsk', 'Who can ask'),
      value: access.whoCanAsk.join(', ') || t('bots.viewOnly.nobodyNamed', 'No one listed')
    }
  ]
  return (
    <Section title={t('bots.settingsView.access', 'Access')}>
      <dl className="flex flex-col gap-2 text-sm">
        {rows.map(({ name, value }) => (
          <div key={name} className="flex min-w-0 gap-3">
            <dt className="w-40 shrink-0 text-muted-foreground">{name}</dt>
            <dd className="min-w-0 wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

function Section({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-2 text-xs font-medium text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  )
}

/** Two lines may read the same, and the page names no ids: a repeat counts up. */
function keyedLines<T extends { text: string }>(lines: readonly T[]): { key: string; line: T }[] {
  const seen = new Map<string, number>()
  return lines.map((line) => {
    const nth = (seen.get(line.text) ?? 0) + 1
    seen.set(line.text, nth)
    return { key: `${nth} ${line.text}`, line }
  })
}

function Lines({
  lines,
  empty
}: {
  lines: readonly { text: string; mark?: React.ReactNode }[]
  /** Said in place of no lines. */
  empty?: string
}): React.JSX.Element {
  return lines.length === 0 ? (
    <p className="text-sm text-muted-foreground">{empty}</p>
  ) : (
    <ul className="flex flex-col gap-1.5 text-sm">
      {keyedLines(lines).map(({ key, line: { text, mark } }) => (
        <li key={key} className="flex min-w-0 items-center gap-2">
          {mark}
          <span className="min-w-0 wrap-anywhere">{text}</span>
        </li>
      ))}
    </ul>
  )
}

function statusLabel(t: Translate, status: BotSharePageStatus): string {
  switch (status) {
    case 'working':
      return t('bots.viewOnly.status.working', 'Working')
    case 'waiting':
      return t('bots.viewOnly.status.waiting', 'Waiting')
    case 'needs_you':
      return t('bots.items.status.needsYou', 'Needs you')
    case 'done':
      return t('bots.viewOnly.status.done', 'Done')
  }
}

function serviceName(t: Translate, service: BotSharePageService): string {
  return service === 'plugin'
    ? t('bots.viewOnly.pluginApp', 'Another chat app')
    : (BOT_CONNECTORS.find(({ id }) => id === service)?.label ?? service)
}
