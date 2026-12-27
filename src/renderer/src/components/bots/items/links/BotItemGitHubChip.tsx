import { useContext, useLayoutEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatLinkPeek } from '@/components/native-chat/links/previews/NativeChatLinkPeek'
import { hasGitHubLinkPeek } from '@/components/native-chat/links/previews/NativeChatGitHubLinkPeek'
import { NativeChatLinkPeekContext } from '@/components/native-chat/links/previews/native-chat-link-peek-context'
import { getTaskPageGitHubWorkItemStateLabel } from '@/components/task-page/github/listing/task-page-github-work-item-status'
import type { BotItemGitHubRow } from '../../../../../../shared/bots/items/bot-item-link-rows'
import { BotItemChipButton } from './BotItemChipButton'
import { gitHubIcon, useOpenWeb } from './BotItemLinks'
import {
  checksLabel,
  GITHUB_RETRY_KEY,
  useGitHubLinkPeekFallback
} from './bot-item-github-peek-content'
import { useBotItemLivePr } from './use-bot-item-live-pr'

/** A PR or issue chip: the GitHub card a chat's link shows when Orca can look the item up, opening
 *  below the chip so a second line's card leaves the first line in view; the tooltip otherwise. */
export function BotItemGitHubChip({
  row: hostRow,
  visible,
  byRef = false,
  preview = true,
  onState
}: {
  row: BotItemGitHubRow
  visible: boolean
  /** Named `owner/repo#n` with its state beside it, rather than by its title. */
  byRef?: boolean
  /** Off inside a hover card, where a second card would take its first Escape. */
  preview?: boolean
  /** Hears the state the chip displays, for a list ordered by it. */
  onState?: (key: string, state: NonNullable<BotItemGitHubRow['state']>) => void
}): React.JSX.Element {
  const row = useBotItemLivePr(hostRow, visible)
  useLayoutEffect(() => {
    if (row.state) {
      onState?.(row.key, row.state)
    }
  }, [row.key, row.state, onState])
  const t = useTranslate()
  const openWeb = useOpenWeb()
  const peekable = hasGitHubLinkPeek(useContext(NativeChatLinkPeekContext), row.url)
  const card = preview && peekable
  const state = row.state
    ? getTaskPageGitHubWorkItemStateLabel({ type: row.type, state: row.state }, t)
    : null
  const tip = [
    byRef ? row.title : null,
    state ?? t('bots.items.link.notRead', 'Not read yet'),
    checksLabel(t, row.checks),
    byRef ? null : row.repo
  ]
    .filter(Boolean)
    .join(' · ')
  const title =
    row.title ??
    (row.type === 'pr'
      ? t('bots.items.link.pr', 'PR #{{number}}', { number: row.number })
      : t('bots.items.link.issue', 'Issue #{{number}}', {
          number: row.number
        }))
  const label = byRef ? `${row.repo}#${row.number}` : title
  const repo = row.showRepo ? row.repo : null
  // The title gives way first, then a long other repo; the number always shows.
  const number = row.title ? `#${row.number}` : null
  const suffix = repo ? (
    <span className="grid max-w-32 grid-cols-[minmax(0,1fr)_auto]">
      <span className="truncate">{repo}</span>
      {number}
    </span>
  ) : (
    number
  )
  // Until the lookup answers, and if it fails, the card says what the tooltip would have.
  const fallback = useGitHubLinkPeekFallback(label, tip)
  const chip = (
    <BotItemChipButton
      icon={gitHubIcon(row)}
      label={byRef ? row.repo : label}
      labelEnd={byRef ? `#${row.number}` : undefined}
      suffix={byRef ? state : suffix}
      tip={tip}
      tooltip={!card}
      tooltipSide={byRef ? 'left' : 'bottom'}
      onClick={(event) => openWeb(row.url, event)}
    />
  )
  return card ? (
    <NativeChatLinkPeek
      href={row.url}
      side="bottom"
      githubFallback={fallback.pending}
      githubFailedFallback={fallback.failed}
      retryKey={GITHUB_RETRY_KEY}
    >
      {chip}
    </NativeChatLinkPeek>
  ) : (
    chip
  )
}
