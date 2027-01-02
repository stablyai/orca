import type { BotChatIdentity } from '../../../bots/chats/use-bot-chat-identity'
import { BotAvatarTile } from '../../../bots/avatars/BotAvatar'
import { useContext, type ReactNode } from 'react'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  type NativeChatTurnStatus,
  describeNativeChatTurnStatus,
  NATIVE_CHAT_TURN_STATUS_COPY
} from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { useNativeChatElapsedSeconds } from './use-native-chat-elapsed-seconds'
import { NativeChatTimelineRightSlot } from '../../messages/events/native-chat-timeline-row'

// Literal keys with literal fallbacks: a dynamic key registers no catalog reference.
function turnStatusLabel(
  key: ReturnType<typeof describeNativeChatTurnStatus>['key'],
  duration: string,
  t: Translate = translate
): string {
  switch (key) {
    case 'workedFor':
      return t('components.native-chat.status.workedFor', NATIVE_CHAT_TURN_STATUS_COPY.workedFor, {
        value0: duration
      })
    case 'interruptedAfter':
      return t(
        'components.native-chat.status.interruptedAfter',
        NATIVE_CHAT_TURN_STATUS_COPY.interruptedAfter,
        { value0: duration }
      )
    case 'failedAfter':
      return t(
        'components.native-chat.status.failedAfter',
        NATIVE_CHAT_TURN_STATUS_COPY.failedAfter,
        { value0: duration }
      )
    case 'workingFor':
      return t(
        'components.native-chat.status.workingFor',
        NATIVE_CHAT_TURN_STATUS_COPY.workingFor,
        { value0: duration }
      )
  }
}

/** Run the clock beneath the prompt; after settlement its duration toggles turn details. */
export function NativeChatWorkingStatus({
  bot,
  pendingLabel,
  startedAt,
  workedSeconds,
  verdict,
  tokenUsage,
  expanded = false,
  onToggleExpanded,
  actions,
  joinsBelow = false
}: {
  bot?: BotChatIdentity | null
  /** Drawn in place of the clock. */
  pendingLabel?: ReactNode
  startedAt: number | null
  workedSeconds?: number | null
  verdict?: AgentTurnOutcome
  tokenUsage?: NativeChatTurnStatus['tokenUsage']
  expanded?: boolean
  onToggleExpanded?: () => void
  /** Controls at the line's end. */
  actions?: ReactNode
  /** A work or compaction row sits right below, so the line draws it the small gap under it
   *  (`-mb-2`; the slot estimate agrees). */
  joinsBelow?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const locale = useIntlLocale()
  const elapsedSeconds = useNativeChatElapsedSeconds(
    startedAt,
    workedSeconds == null && !pendingLabel
  )

  const { key, duration } = describeNativeChatTurnStatus(
    { workedSeconds, elapsedSeconds, verdict },
    t
  )
  const status = typeof pendingLabel === 'string' ? pendingLabel : turnStatusLabel(key, duration, t)
  const tokens =
    tokenUsage && workedSeconds != null
      ? tokenUsage.turn === undefined
        ? t('components.native-chat.status.sessionTokens', '{{session}} session tokens', {
            session: tokenUsage.session.toLocaleString(locale)
          })
        : t(
            'components.native-chat.status.turnTokens',
            '{{turn}} tokens this turn · {{session}} in session',
            {
              turn: tokenUsage.turn.toLocaleString(locale),
              session: tokenUsage.session.toLocaleString(locale)
            }
          )
      : null
  const label = tokens ? `${status} · ${tokens}` : status
  const detailsLabel = t(
    'components.native-chat.status.toggleDetails',
    NATIVE_CHAT_TURN_STATUS_COPY.toggleDetails
  )
  const identity = bot ? (
    <span role="img" aria-label={bot.name} className={cn('shrink-0', !bot.showName && 'mr-1')}>
      <BotAvatarTile
        src={bot.src}
        outfit={bot.outfit}
        fallback={bot.fallback}
        className="size-6 text-xs @max-[18em]/turn:size-5"
      />
    </span>
  ) : null
  const hasHeader = bot?.showName || actions
  // `tabular-nums`: the live clock reflows its own label every second otherwise.
  const className = cn(
    'flex min-h-6 items-center text-sm text-chat-foreground-faint tabular-nums',
    bot?.showName
      ? 'min-w-0 flex-wrap @[18em]/turn:gap-x-2 @max-[18em]/turn:col-span-full @max-[18em]/turn:row-span-2 @max-[18em]/turn:row-start-1 @max-[18em]/turn:grid @max-[18em]/turn:grid-cols-subgrid @max-[18em]/turn:grid-rows-subgrid'
      : 'gap-1',
    // Balance the avatar and both gaps while the divider fits beside it.
    bot &&
      !bot.showName &&
      pendingLabel &&
      '@max-sm:has-[[role=separator]]:flex-wrap @sm:has-[[role=separator]]:pe-8',
    !hasHeader && joinsBelow && '-mb-2'
  )
  const caret =
    workedSeconds != null && onToggleExpanded ? (
      <NativeChatTimelineRightSlot
        kind="chevron"
        open={expanded}
        revealOnHover={false}
        className="ms-0 size-3.5 text-current group-hover/timeline-row:text-current"
      />
    ) : null
  const active = workedSeconds == null && !pendingLabel
  const activity =
    workedSeconds == null && pendingLabel ? (
      <div className="min-w-0 grow has-[[role=separator]]:basis-full @max-[18em]/turn:col-span-full">
        {pendingLabel}
      </div>
    ) : null
  const content = bot?.showName ? (
    <>
      <span className="flex min-w-0 items-center gap-2 @max-[18em]/turn:gap-1">
        {identity}
        <span className="truncate text-chat-foreground @max-[18em]/turn:text-xs" title={bot.name}>
          {bot.name}
        </span>
      </span>
      {activity ?? (
        <span className="flex min-w-0 items-center gap-1 text-balance @max-[18em]/turn:col-span-full @max-[18em]/turn:text-xs">
          {pendingLabel ?? label}
          {caret}
        </span>
      )}
    </>
  ) : (
    <>
      {identity}
      {activity ?? <span className="min-w-0">{pendingLabel ?? label}</span>}
      {caret}
    </>
  )
  // Built inline, not in a nested function, so the React Compiler memoizes this component.
  const line =
    workedSeconds != null && onToggleExpanded ? (
      <button
        type="button"
        data-native-chat-turn-status="settled"
        className={cn(
          className,
          'group/timeline-row w-full text-left hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
        )}
        aria-label={
          bot
            ? `${bot.name}, ${label}, ${detailsLabel}`
            : tokens
              ? [label, detailsLabel].join(', ')
              : detailsLabel
        }
        aria-expanded={expanded}
        onClick={() => {
          if (!expanded) {
            transcriptScroll?.readerLeavesEnd()
          }
          onToggleExpanded()
        }}
      >
        {content}
      </button>
    ) : (
      <div
        className={className}
        data-native-chat-turn-status={active ? 'active' : 'settled'}
        // Once settled, screen readers read the visible "Worked for…" text instead.
        aria-label={
          active
            ? [
                bot?.name,
                t(
                  'components.native-chat.status.responding',
                  NATIVE_CHAT_TURN_STATUS_COPY.responding
                )
              ]
                .filter(Boolean)
                .join(', ')
            : undefined
        }
      >
        {content}
      </div>
    )
  // Share the action column so narrow turns can use the entire second line for the duration.
  return hasHeader ? (
    <div
      className={cn(
        '@container/turn grid grid-cols-[minmax(0,1fr)_auto] items-center text-sm',
        joinsBelow && '-mb-2'
      )}
    >
      {line}
      {actions ? (
        <div className="col-start-2 row-start-1 flex items-center gap-1 self-start @[18em]/turn:pl-2">
          {actions}
        </div>
      ) : null}
    </div>
  ) : (
    line
  )
}
