import type { BotChatIdentity } from '../../../bots/use-bot-chat-identity'
import { BotAvatarTile } from '../../../bots/BotAvatar'
import { BotAvatarStatusBadge, botAvatarBadgeCutout } from '../../../bots/bot-avatar-status-badge'
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  describeNativeChatTurnStatus,
  NATIVE_CHAT_TURN_STATUS_COPY
} from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import type { AgentTurnOutcome } from '../../../../../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { useNativeChatElapsedSeconds } from './use-native-chat-elapsed-seconds'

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
  avatarBadgeStatus = null,
  pendingLabel,
  startedAt,
  workedSeconds,
  verdict,
  expanded = false,
  onToggleExpanded,
  statusExtra,
  actions,
  joinsBelow = false
}: {
  bot?: BotChatIdentity | null
  /** Optional bottom-right corner badge drawn on the 24px bot avatar (e.g. `'working'`). */
  avatarBadgeStatus?: WorktreeStatus | null
  pendingLabel?: string
  startedAt: number | null
  workedSeconds?: number | null
  verdict?: AgentTurnOutcome
  expanded?: boolean
  onToggleExpanded?: () => void
  /** Optional inline status indicator placed immediately after the turn status label. */
  statusExtra?: ReactNode
  /** Controls at the line's end. */
  actions?: ReactNode
  /** A work or compaction row sits right below, so the line draws it the small gap under it
   *  (`-mb-2`; the slot estimate agrees). */
  joinsBelow?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const elapsedSeconds = useNativeChatElapsedSeconds(
    startedAt,
    workedSeconds == null && !pendingLabel
  )

  const { key, duration } = describeNativeChatTurnStatus({
    workedSeconds,
    elapsedSeconds,
    verdict
  })
  const label = pendingLabel ?? turnStatusLabel(key, duration, t)
  const detailsLabel = t(
    'components.native-chat.status.toggleDetails',
    NATIVE_CHAT_TURN_STATUS_COPY.toggleDetails
  )
  const avatarBadge = avatarBadgeStatus
    ? { status: avatarBadgeStatus, sleeping: false, compact: true }
    : null
  const identity = bot ? (
    <span
      role="img"
      aria-label={bot.name}
      data-bot-avatar-badge={avatarBadgeStatus ?? undefined}
      className="relative mr-1 shrink-0"
    >
      <BotAvatarTile
        src={bot.src}
        outfit={bot.outfit}
        fallback={bot.fallback}
        style={avatarBadge ? botAvatarBadgeCutout(avatarBadge) : undefined}
        className="size-6 text-xs"
      />
      {avatarBadge ? <BotAvatarStatusBadge {...avatarBadge} /> : null}
    </span>
  ) : null
  // `tabular-nums`: the live clock reflows its own label every second otherwise.
  const className = cn(
    'flex min-h-6 items-center gap-1 text-sm text-chat-foreground-faint tabular-nums',
    !actions && !statusExtra && joinsBelow && '-mb-2'
  )
  const caret =
    workedSeconds != null && onToggleExpanded ? (
      <ChevronRight
        className={cn(
          'size-3.5 transition-transform motion-reduce:transition-none',
          expanded && 'rotate-90'
        )}
        aria-hidden="true"
      />
    ) : null
  const active = workedSeconds == null && !pendingLabel
  const content = (
    <>
      {identity}
      {bot?.showName ? <span className="mr-1 text-chat-foreground">{bot.name}</span> : null}
      <span>{label}</span>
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
          statusExtra ? 'w-auto' : 'w-full',
          'text-left hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
        )}
        aria-label={bot ? `${bot.name}, ${label}, ${detailsLabel}` : detailsLabel}
        aria-expanded={expanded}
        onClick={onToggleExpanded}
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
  if (!actions && !statusExtra) {
    return line
  }
  return (
    <div className={cn('flex min-h-6 items-center gap-2', joinsBelow && '-mb-2')}>
      {statusExtra ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          {line}
          {statusExtra}
        </div>
      ) : (
        <div className="min-w-0 flex-1">{line}</div>
      )}
      {actions}
    </div>
  )
}
