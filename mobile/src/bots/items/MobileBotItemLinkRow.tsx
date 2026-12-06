// One of an item's links as a phone row, in the desktop's rows (shared botItemLinkRows): workers as the chats
// tree draws them, PRs and issues with live state, web links, files. What the desktop's hover tooltip says
// (state, checks, repo) is the row's accessibility label and its long-press sheet's message.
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
  X
} from 'lucide-react-native'
import type { ReactNode } from 'react'
import {
  botItemWorkerRow,
  type BotItemGitHubRow,
  type BotItemLinkRow
} from '../../../../src/shared/bots/bot-item-link-rows'
import { itemAutomationRowLabel } from '../../../../src/shared/automations/automation-wait-label'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { openExternalLink } from '../../platform/external-links/external-link'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ListRow, type ListRowLeading } from '../../ui/components/ListRow'
import { Icon, type UiIcon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { prStateColor } from '../../worktree/row-presentation/WorktreeMetaGlyphs'
import { MobileConnectorLogo } from '../MobileConnectorSourceIcon'
import { botWorkerStateWord, MobileBotWorkerRow } from '../MobileBotWorkerRow'

const ICON = 20
/** Every link row's leading slot, as the worker rows' among them, so all their titles share one edge. */
export const BOT_ITEM_LINK_LEADING_WIDTH = 24

function leading(node: ReactNode): ListRowLeading {
  return {
    kind: 'custom',
    width: BOT_ITEM_LINK_LEADING_WIDTH,
    node: <View className="items-center">{node}</View>
  }
}

function MutedIcon({ icon }: { icon: UiIcon }) {
  const colors = useUiColors()
  return <Icon icon={icon} size={ICON} color={colors.mutedForeground} />
}

function stateWord(row: BotItemGitHubRow, t: Translate): string {
  if (!row.state) {
    return t('bots.items.link.notRead', 'Not read yet')
  }
  switch (row.state) {
    case 'merged':
      return t('bots.items.link.merged', 'Merged')
    case 'draft':
      return t('bots.items.link.draft', 'Draft')
    case 'closed':
      return t('bots.items.link.closed', 'Closed')
    case 'open':
      return t('bots.items.link.open', 'Open')
  }
}

function checksWord(checks: string | null, t: Translate): string | null {
  return checks === 'success'
    ? t('bots.items.link.checksPassing', 'Checks passing')
    : checks === 'failure'
      ? t('bots.items.link.checksFailing', 'Checks failing')
      : checks === 'pending'
        ? t('bots.items.link.checksPending', 'Checks pending')
        : null
}

/** The desktop tooltip's line: "Open · Checks failing · stablyai/orca#41230". */
function gitHubStateLine(row: BotItemGitHubRow, t: Translate): string {
  return [stateWord(row, t), checksWord(row.checks, t), `${row.repo}#${row.number}`]
    .filter(Boolean)
    .join(' · ')
}

function gitHubTitle(row: BotItemGitHubRow, t: Translate): string {
  return (
    row.title ??
    (row.type === 'pr'
      ? t('bots.items.link.pr', 'PR #{{number}}', { number: row.number })
      : t('bots.items.link.issue', 'Issue #{{number}}', { number: row.number }))
  )
}

function serverPrTitle(t: Translate): string {
  return t('bots.items.link.serverPr', 'PR not shown for server work yet')
}

function automationTitle(
  row: Extract<BotItemLinkRow, { kind: 'automation' }>,
  t: Translate
): string {
  return itemAutomationRowLabel(row, t)
}

function automationStatusLine(t: Translate): string {
  return t('bots.items.link.automationOn', 'Will wake the agent for this item')
}

// PR and issue states keep the git colours (domain colours, not Paper tokens).
function GitHubIcon({ row }: { row: BotItemGitHubRow }) {
  const colors = useMobileColors()
  if (!row.state) {
    return <MutedIcon icon={row.type === 'pr' ? GitPullRequest : CircleDot} />
  }
  if (row.type === 'issue') {
    return row.state === 'closed' ? (
      <Icon icon={CircleCheck} size={ICON} color={prStateColor('merged', colors)} />
    ) : (
      <Icon icon={CircleDot} size={ICON} color={prStateColor('open', colors)} />
    )
  }
  const color = prStateColor(row.state, colors)
  switch (row.state) {
    case 'merged':
      return <Icon icon={GitMerge} size={ICON} color={color} />
    case 'closed':
      return <Icon icon={GitPullRequestClosed} size={ICON} color={color} />
    case 'draft':
      return <Icon icon={GitPullRequestDraft} size={ICON} color={color} />
    case 'open':
      return <Icon icon={GitPullRequest} size={ICON} color={color} />
  }
}

/** CI only where it can still change: open and draft PRs with a finished result. */
function CiMark({ row }: { row: BotItemGitHubRow }) {
  const colors = useUiColors()
  if (
    row.type !== 'pr' ||
    (row.state !== 'open' && row.state !== 'draft') ||
    (row.checks !== 'success' && row.checks !== 'failure')
  ) {
    return null
  }
  return row.checks === 'success' ? (
    <Icon icon={Check} size={16} color={colors.successText} />
  ) : (
    <Icon icon={X} size={16} color={colors.dangerText} />
  )
}

/** What a link says in the UI's language beyond its name, so searches match visible fallbacks and states. */
export function botItemLinkSearchWords(row: BotItemLinkRow, t: Translate): string {
  switch (row.kind) {
    case 'github':
      return [row.title ? null : gitHubTitle(row, t), stateWord(row, t), checksWord(row.checks, t)]
        .filter(Boolean)
        .join('\n')
    case 'server-pr':
      return serverPrTitle(t)
    case 'automation':
      return [automationTitle(row, t), automationStatusLine(t)].filter(Boolean).join('\n')
    case 'worker': {
      const fallbackTitle =
        (row.link.title ?? row.link.ref) ? null : t('bots.chats.untitledWorker', 'Worker')
      const stateWord = botWorkerStateWord(botItemWorkerRow(row.link).state, t)
      return [fallbackTitle, stateWord].filter(Boolean).join('\n')
    }
    case 'web':
    case 'file':
      return ''
  }
}

/** What a long press on a link offers: its full name and line, and what Copy copies. */
export type BotItemLinkPress = { title: string; message?: string; url?: string; copy: string }

export function MobileBotItemLinkRow({
  bot,
  entry,
  onOpenWorker,
  onOpenFile,
  onLongPress
}: {
  bot: { id: string; name: string }
  entry: BotItemLinkRow
  onOpenWorker: (worker: BotChatTreeWorker) => void
  /** Opens a file in the bot's folder; refuses one outside it. */
  onOpenFile: (path: string) => void
  onLongPress: (press: BotItemLinkPress) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  switch (entry.kind) {
    case 'worker': {
      const worker = botItemWorkerRow(entry.link)
      return (
        <MobileBotWorkerRow
          bot={bot}
          worker={worker}
          nested={false}
          onOpen={worker.neverStarted ? undefined : () => onOpenWorker(worker)}
        />
      )
    }
    case 'github': {
      const title = gitHubTitle(entry, t)
      const line = gitHubStateLine(entry, t)
      const where = `${entry.showRepo ? entry.repo : ''}#${entry.number}`
      return (
        <ListRow
          title={title}
          leading={leading(<GitHubIcon row={entry} />)}
          {...(entry.title ? { value: where } : {})}
          trailing={<CiMark row={entry} />}
          accessibilityLabel={`${title}, ${line}`}
          onPress={() => openExternalLink(entry.url)}
          onLongPress={() => onLongPress({ title, message: line, url: entry.url, copy: entry.url })}
        />
      )
    }
    case 'server-pr':
      return (
        <ListRow
          title={serverPrTitle(t)}
          leading={leading(<MutedIcon icon={GitPullRequest} />)}
          disabled
        />
      )
    case 'web':
      return (
        <ListRow
          title={entry.title}
          leading={leading(
            entry.brand ? (
              <MobileConnectorLogo source={entry.brand} size={ICON} />
            ) : (
              <MutedIcon icon={Link2} />
            )
          )}
          accessibilityLabel={`${entry.title}, ${entry.tip}`}
          onPress={() => openExternalLink(entry.url)}
          onLongPress={() =>
            onLongPress({
              title: entry.title,
              message: entry.tip,
              url: entry.url,
              copy: entry.url
            })
          }
        />
      )
    case 'file':
      return (
        <ListRow
          title={entry.name}
          leading={leading(<MutedIcon icon={FileText} />)}
          accessibilityLabel={`${entry.name}, ${entry.path}`}
          onPress={() => onOpenFile(entry.path)}
          onLongPress={() =>
            onLongPress({ title: entry.name, message: entry.path, copy: entry.path })
          }
        />
      )
    case 'automation': {
      const title = automationTitle(entry, t)
      const line = automationStatusLine(t)
      return (
        <ListRow
          title={title}
          subtitle={line}
          subtitleLines={2}
          leading={leading(<MutedIcon icon={Hourglass} />)}
        />
      )
    }
  }
}
