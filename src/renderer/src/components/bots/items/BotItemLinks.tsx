// An item's Links block: one row per link (workers, PRs and issues with live state, Linear, other links,
// files, automations), each with its icon, name, a muted label and a fixed slot for CI or Stop. Every link
// opens on click or Enter: web links as the workspace card's linked PR does (the link setting's popover or
// browser), files in Orca's editor, only from the bot's folder, workers as the Chats tab opens them.
import {
  Check,
  CircleCheck,
  CircleDot,
  FileText,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Hourglass,
  Link2,
  X,
  type LucideIcon
} from 'lucide-react'
import { useContext, useMemo, useRef, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useNativeChatLinkClick } from '@/components/native-chat/links/actions/native-chat-link-click-context'
import { NativeChatLinkPeek } from '@/components/native-chat/links/previews/NativeChatLinkPeek'
import { hasGitHubLinkPeek } from '@/components/native-chat/links/previews/NativeChatGitHubLinkPeek'
import { NativeChatLinkPeekContext } from '@/components/native-chat/links/previews/native-chat-link-peek-context'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  getTaskPageGitHubPRIconTone,
  getTaskPageGitHubWorkItemStateLabel
} from '@/components/task-page/github/listing/task-page-github-work-item-status'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemLinkView } from '../../../../../shared/bots/bot-items'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { useBotGroupFileContexts } from '../BotGroupTranscriptOwner'
import {
  BOT_ITEM_LINK_ROWS,
  botItemLinkPage,
  botItemLinkRows,
  type BotItemGitHubRow,
  type BotItemLinkRow
} from '../../../../../shared/bots/bot-item-link-rows'
import { botItemLinkPagePreview } from '../../../../../shared/bots/bot-item-link-order'
import { openBotItemFile, type BotItemFileContext } from './bot-item-file-open'
import { useBotItemLivePr, useBotItemPrWorkspacesVisible } from './use-bot-item-live-pr'
import { BotItemMoreButton } from './BotItemMoreButton'
import {
  BotItemLinkLine,
  BotItemLinkMiddleTruncated,
  BotItemLinkName,
  botItemLinkTip
} from './BotItemLinkLine'
import { BotItemWorkerLinkRow } from './BotItemWorkerLinkRow'
import {
  checksLabel,
  GITHUB_RETRY_KEY,
  useGitHubLinkPeekFallback
} from './bot-item-github-peek-content'

const PR_ICONS: Record<NonNullable<BotItemGitHubRow['state']>, LucideIcon> = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed
}

const noFolders: never[] = []

// Each cache the store holds, its titles by upper-cased identifier: built once per cache, shared by
// every Linear row, so a store write elsewhere costs a row one lookup, not a scan of the cache.
const linearTitlesByCache = new WeakMap<AppState['linearIssueCache'], ReadonlyMap<string, string>>()

function linearTitles(cache: AppState['linearIssueCache']): ReadonlyMap<string, string> {
  let titles = linearTitlesByCache.get(cache)
  if (!titles) {
    const byIdentifier = new Map<string, string>()
    for (const entry of Object.values(cache)) {
      const identifier = entry?.data?.identifier.toUpperCase()
      if (identifier && entry?.data && !byIdentifier.has(identifier)) {
        byIdentifier.set(identifier, entry.data.title)
      }
    }
    titles = byIdentifier
    linearTitlesByCache.set(cache, titles)
  }
  return titles
}

/** A Linear issue's title, when Orca's Linear cache has read it; never a fetch of its own. */
export function useLinearTitle(identifier: string | null): string | null {
  return useAppStore((state) =>
    identifier ? (linearTitles(state.linearIssueCache).get(identifier) ?? null) : null
  )
}

/** The item view's link handler: the workspace card's popover and destinations, from the bot's folder. A
 *  click it leaves alone (a plain click when the setting opens nothing) goes to the system browser, as the
 *  workspace card's link falls through to its anchor. */
export function useOpenWeb(): (url: string, event: MouseEvent<HTMLElement>) => void {
  const onLinkClick = useNativeChatLinkClick()
  return (url, event) => {
    if (!onLinkClick) {
      openAppHttpLink(url, { event })
      return
    }
    onLinkClick(event, url)
    if (!event.defaultPrevented) {
      openAppHttpLink(url, { event, destination: 'system' })
    }
  }
}

/** Shape and color both say the state, as the task page draws PRs; an issue reads green open, purple done. */
export function gitHubIcon(row: BotItemGitHubRow): React.JSX.Element {
  if (!row.state) {
    const Icon = row.type === 'pr' ? GitPullRequest : CircleDot
    return <Icon className="size-3.5 text-muted-foreground" />
  }
  if (row.type === 'issue') {
    const done = row.state === 'closed'
    const Icon = done ? CircleCheck : CircleDot
    return (
      <Icon
        className={cn(
          'size-3.5',
          getTaskPageGitHubPRIconTone({
            type: 'pr',
            state: done ? 'merged' : 'open'
          })
        )}
      />
    )
  }
  const Icon = PR_ICONS[row.state]
  return (
    <Icon
      className={cn('size-3.5', getTaskPageGitHubPRIconTone({ type: 'pr', state: row.state }))}
    />
  )
}

/** CI only where it can still change: open and draft PRs, and only once it has an outcome. */
function ciGlyph(t: Translate, row: BotItemGitHubRow): React.JSX.Element | null {
  if (
    row.type !== 'pr' ||
    (row.state !== 'open' && row.state !== 'draft') ||
    (row.checks !== 'success' && row.checks !== 'failure')
  ) {
    return null
  }
  const ok = row.checks === 'success'
  const Icon = ok ? Check : X
  return (
    <Icon
      role="img"
      aria-label={checksLabel(t, row.checks) ?? undefined}
      strokeWidth={2.5}
      className={cn('size-3', ok ? 'text-status-success' : 'text-destructive')}
    />
  )
}

function GitHubRow({ row: hostRow }: { row: BotItemGitHubRow }): React.JSX.Element {
  const row = useBotItemLivePr(hostRow)
  const t = useTranslate()
  const openWeb = useOpenWeb()
  const card = hasGitHubLinkPeek(useContext(NativeChatLinkPeekContext), row.url)
  const where = `${row.showRepo ? row.repo : ''}#${row.number}`
  const tip = [
    row.state
      ? getTaskPageGitHubWorkItemStateLabel({ type: row.type, state: row.state }, t)
      : t('bots.items.link.notRead', 'Not read yet'),
    checksLabel(t, row.checks),
    row.repo
  ]
    .filter(Boolean)
    .join(' · ')
  const name =
    row.title ??
    (row.type === 'pr'
      ? t('bots.items.link.pr', 'PR #{{number}}', {
          number: row.number
        })
      : t('bots.items.link.issue', 'Issue #{{number}}', {
          number: row.number
        }))
  const fallback = useGitHubLinkPeekFallback(name, tip)
  return (
    <BotItemLinkLine
      icon={gitHubIcon(row)}
      name={<BotItemLinkName muted={!row.title}>{name}</BotItemLinkName>}
      label={row.title ? where : row.showRepo ? row.repo : null}
      slot={ciGlyph(t, row)}
      onClick={(event) => openWeb(row.url, event)}
      wrap={
        card
          ? (button) => (
              <NativeChatLinkPeek
                href={row.url}
                side="bottom"
                githubFallback={fallback.pending}
                githubFailedFallback={fallback.failed}
                retryKey={GITHUB_RETRY_KEY}
              >
                {button}
              </NativeChatLinkPeek>
            )
          : botItemLinkTip(tip)
      }
    />
  )
}

/** A web link. A Linear issue reads as its key and "Linear", or as its title and key once Orca's Linear
 *  cache has read it. */
function WebRow({ row }: { row: Extract<BotItemLinkRow, { kind: 'web' }> }): React.JSX.Element {
  const t = useTranslate()
  const linearTitle = useLinearTitle(row.linear)
  const openWeb = useOpenWeb()
  return (
    <BotItemLinkLine
      icon={
        row.brand ? (
          <BotAppBrandLogo app={{ id: row.brand }} size="xs" />
        ) : (
          <Link2 className="size-3.5 text-muted-foreground" />
        )
      }
      name={
        linearTitle ? (
          <BotItemLinkName>{linearTitle}</BotItemLinkName>
        ) : row.linear ? (
          <BotItemLinkName>{row.title}</BotItemLinkName>
        ) : (
          <BotItemLinkMiddleTruncated text={row.title} />
        )
      }
      label={linearTitle ? row.title : row.linear ? t('bots.items.link.linear', 'Linear') : null}
      onClick={(event) => openWeb(row.url, event)}
      wrap={botItemLinkTip(row.tip)}
    />
  )
}

function Row({
  bot,
  chat,
  row,
  fileContext
}: {
  bot: Bot
  chat: string
  row: BotItemLinkRow
  fileContext: BotItemFileContext | undefined
}): React.JSX.Element {
  const t = useTranslate()
  switch (row.kind) {
    case 'worker':
      return <BotItemWorkerLinkRow bot={bot} chat={chat} link={row.link} />
    case 'github':
      return <GitHubRow row={row} />
    case 'server-pr':
      return (
        <BotItemLinkLine
          icon={<GitPullRequest className="size-3.5 text-muted-foreground" />}
          name={
            <BotItemLinkName>
              {t('bots.items.link.serverPr', 'PR not shown for server work yet')}
            </BotItemLinkName>
          }
          disabled
        />
      )
    case 'web':
      return <WebRow row={row} />
    case 'file':
      return (
        <BotItemLinkLine
          icon={<FileText className="size-3.5 text-muted-foreground" />}
          name={<BotItemLinkName>{row.name}</BotItemLinkName>}
          wrap={botItemLinkTip(row.path)}
          disabled={!fileContext}
          onClick={() => {
            if (fileContext) {
              void openBotItemFile(row.path, fileContext)
            }
          }}
        />
      )
    case 'automation':
      return (
        <BotItemLinkLine
          icon={<Hourglass className="size-3.5 text-muted-foreground" />}
          name={
            <BotItemLinkName>
              {row.name ?? t('bots.items.link.automation', 'Automation')}
            </BotItemLinkName>
          }
          label={
            row.active
              ? t('bots.items.link.automationOnShort', 'On')
              : t('bots.items.link.automationEnded', 'Ended')
          }
          wrap={botItemLinkTip(
            row.active
              ? t('bots.items.link.automationOn', 'Will wake the agent for this item')
              : t('bots.items.link.automationEnded', 'Ended')
          )}
          disabled={!row.active}
        />
      )
  }
}

/** The item's Links block: five rows (running work and PRs first, finished workers last), then "Show
 *  all N", then the newest 50 per page; nothing for an item with no links. */
export function BotItemLinks({
  bot,
  links,
  chat,
  ref
}: {
  bot: Bot
  links: readonly BotItemLinkView[]
  /** The item's chat, as the worker row's hover card names it. */
  chat: string
  /** The block, for the header's "N links" jump. */
  ref?: React.Ref<HTMLElement>
}): React.JSX.Element | null {
  return links.length === 0 ? null : (
    <LinksBlock bot={bot} links={links} chat={chat} sectionRef={ref} />
  )
}

function LinksBlock({
  bot,
  links,
  chat,
  sectionRef
}: {
  bot: Bot
  links: readonly BotItemLinkView[]
  chat: string
  sectionRef?: React.Ref<HTMLElement>
}): React.JSX.Element | null {
  const t = useTranslate()
  const fileContext = useBotItemFileContext(bot)
  // 0: the first five; n: n pages of 50.
  const [pages, setPages] = useState(0)
  const list = useRef<HTMLUListElement | null>(null)
  const total = useMemo(() => botItemLinkRows(links).length, [links])
  // The five: running and failed work and open PRs first, a finished worker after every other link.
  const preview = useMemo(() => botItemLinkPagePreview(links), [links])
  const rows = useMemo(() => {
    if (pages === 0) {
      return preview
    }
    // The five stay where they were; each page adds the next 50 newest below them.
    const keys = new Set(preview.map((row) => row.key))
    const page = botItemLinkPage(links, BOT_ITEM_LINK_ROWS * pages).rows
    return [...preview, ...page.filter((row) => !keys.has(row.key))]
  }, [links, pages, preview])
  const more = Math.min(total - rows.length, BOT_ITEM_LINK_ROWS)
  useBotItemPrWorkspacesVisible(rows)
  const label = t('bots.items.view.links', 'Links')
  const shownBefore = rows.length
  return (
    <section ref={sectionRef} tabIndex={-1} className="outline-none">
      <h3 className="mb-1 text-xs text-muted-foreground">{label}</h3>
      <ul ref={list} aria-label={label} className="flex flex-col">
        {rows.map((row) => (
          <li key={row.key} className="min-w-0">
            <Row bot={bot} chat={chat} row={row} fileContext={fileContext} />
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <BotItemMoreButton
          className="mt-1"
          onClick={() => {
            // Focus moves to the first row it reveals, not back to the page.
            flushSync(() => setPages(pages + 1))
            const revealed = Array.from(list.current?.children ?? []).slice(shownBefore)
            revealed
              .map((item) => item.querySelector<HTMLButtonElement>('button:enabled'))
              .find(Boolean)
              ?.focus()
          }}
        >
          {pages === 0
            ? t('bots.items.view.showAllLinks', 'Show all {{count}}', { count: total })
            : t('bots.items.view.showMoreOf', 'Show {{count}} more of {{total}}', {
                count: more,
                total
              })}
        </BotItemMoreButton>
      ) : null}
    </section>
  )
}

/** Files open only inside the bot's own folder. */
export function useBotItemFileContext(bot: Bot): BotItemFileContext | undefined {
  return useBotGroupFileContexts(noFolders, bot, '').get(bot.id)
}
