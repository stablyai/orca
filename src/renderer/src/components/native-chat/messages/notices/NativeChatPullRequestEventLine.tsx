import { GitPullRequest } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  NativeChatTextBlock,
  PullRequestEventGroupEntry
} from '../../../../../../shared/native-chat/native-chat-types'
import {
  formatPullRequestGroupNames,
  parsePullRequestEventItemId,
  pullRequestEventCommitUrl,
  pullRequestEventPullRequestUrl,
  pullRequestEventShortSha,
  summarizePullRequestEventGroup
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import { NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID } from '../../../settings/chat/native-chat-ci-result-lines-setting-target'
import { NativeChatCardHideButton } from '../disclosure/NativeChatCardHideButton'
import { NativeChatEventRow } from '../events/NativeChatEventRow'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'

function LineLink({
  href,
  className,
  children
}: {
  href: string
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const onLinkClick = useNativeChatLinkClick()
  return (
    <a
      href={href}
      onClick={(event) => onLinkClick?.(event, href)}
      className={cn(
        'rounded-sm text-chat-foreground-faint underline-offset-2 hover:text-chat-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        className
      )}
    >
      {children}
    </a>
  )
}

function PullRequestEventGroupLine({
  entries,
  block,
  messageId,
  timestamp,
  hideAction
}: {
  entries: readonly PullRequestEventGroupEntry[]
  block: NativeChatTextBlock
  messageId?: string
  timestamp: number | null
  hideAction: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const summary = summarizePullRequestEventGroup(entries)
  const lead = summary.failing
    ? t('components.native-chat.ciResultLine.failingLead', 'CI failing on')
    : t('components.native-chat.ciResultLine.greenLead', 'CI green on')
  const countSuffix = t('components.native-chat.ciResultLine.resultsCount', '{{count}} results', {
    count: summary.totalCount,
    defaultValue_one: '{{count}} result'
  })
  const greenOthersSuffix =
    summary.failing && summary.greenPullRequests.length > 0
      ? t('components.native-chat.ciResultLine.greenCount', '{{count}} green', {
          count: summary.greenPullRequests.length
        })
      : null
  const primaryPullRequests = summary.failing
    ? summary.failingPullRequests
    : summary.greenPullRequests
  const names = formatPullRequestGroupNames(primaryPullRequests)
  const singlePullRequest = summary.pullRequests.length === 1 ? summary.pullRequests[0] : null
  const trailingMeta = greenOthersSuffix
    ? ` · ${greenOthersSuffix} · ${countSuffix}`
    : ` · ${countSuffix}`
  const label = singlePullRequest
    ? `${lead} ${singlePullRequest.event.repo}#${singlePullRequest.event.number} ${t('components.native-chat.ciResultLine.at', 'at')} ${pullRequestEventShortSha(singlePullRequest.event.headSha)}${trailingMeta}`
    : names
      ? `${lead} ${names}${trailingMeta}`
      : `${block.text}${trailingMeta}`
  return (
    <NativeChatEventRow
      icon={<GitPullRequest aria-hidden className="size-3.5" />}
      badge={summary.failing ? 'failed' : 'passed'}
      label={label}
      timestamp={block.ciResultAt ?? timestamp}
      action={hideAction}
      disclosureKey={messageId ? `pr-event-group:${messageId}` : undefined}
      clampDetails={false}
      detailsAreRows
      details={
        <div className="space-y-0.5">
          {entries.map((entry) => (
            <NativeChatPullRequestEventLine
              key={entry.messageId}
              block={entry.block}
              messageId={entry.messageId}
              timestamp={entry.timestamp}
              showHideAction={false}
            />
          ))}
        </div>
      }
    >
      <span className="flex min-w-0">
        <span className="min-w-0 truncate">
          {singlePullRequest ? (
            <>
              {lead}{' '}
              <span className="text-chat-foreground">
                {`${singlePullRequest.event.repo}#${singlePullRequest.event.number}`}
              </span>{' '}
              {t('components.native-chat.ciResultLine.at', 'at')}{' '}
              {pullRequestEventShortSha(singlePullRequest.event.headSha)}
            </>
          ) : names ? (
            <>
              {lead} <span className="text-chat-foreground">{names}</span>
            </>
          ) : (
            block.text
          )}
        </span>
        <span className="shrink-0 whitespace-pre text-chat-foreground-faint">{trailingMeta}</span>
      </span>
    </NativeChatEventRow>
  )
}

/** "CI failing on orca#3 at 8d5f74b": a status row per finished CI result, hideable like the other chat cards. */
export function NativeChatPullRequestEventLine({
  block,
  messageId,
  timestamp = null,
  showHideAction = true
}: {
  block: NativeChatTextBlock
  messageId?: string
  timestamp?: number | null
  showHideAction?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hideAction = showHideAction ? (
    <NativeChatCardHideButton
      inline
      updates={{ nativeChatCiResultLines: false }}
      settingSectionId={NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID}
      hiddenMessage={t(
        'components.native-chat.ciResultLine.hidden',
        "Orca won't show CI result lines anymore"
      )}
      ariaLabel={t('components.native-chat.ciResultLine.hide', "Don't show CI result lines")}
    />
  ) : undefined
  if (block.pullRequestEventGroup && block.pullRequestEventGroup.length > 1) {
    return (
      <PullRequestEventGroupLine
        entries={block.pullRequestEventGroup}
        block={block}
        messageId={messageId}
        timestamp={timestamp}
        hideAction={hideAction}
      />
    )
  }
  const event = messageId ? parsePullRequestEventItemId(messageId) : null
  const failing = block.tone === 'failure'
  return (
    <NativeChatEventRow
      icon={<GitPullRequest aria-hidden className="size-3.5" />}
      badge={failing ? 'failed' : 'passed'}
      timestamp={block.ciResultAt ?? timestamp}
      action={hideAction}
    >
      {event ? (
        // Only the lead and PR name truncate, so the commit link always stays reachable.
        <span className="flex min-w-0">
          <LineLink href={pullRequestEventPullRequestUrl(event)} className="min-w-0 truncate">
            {failing
              ? t('components.native-chat.ciResultLine.failingLead', 'CI failing on')
              : t('components.native-chat.ciResultLine.greenLead', 'CI green on')}{' '}
            <span className="text-chat-foreground">{`${event.repo}#${event.number}`}</span>
          </LineLink>
          <span className="shrink-0 whitespace-pre">
            {' '}
            {t('components.native-chat.ciResultLine.at', 'at')}{' '}
            <LineLink href={pullRequestEventCommitUrl(event)}>
              {pullRequestEventShortSha(event.headSha)}
            </LineLink>
          </span>
        </span>
      ) : (
        block.text
      )}
    </NativeChatEventRow>
  )
}
