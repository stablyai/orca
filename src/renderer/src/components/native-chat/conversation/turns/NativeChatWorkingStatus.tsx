import type { BotChatIdentity } from '../../../bots/use-bot-chat-identity'
import { BotAvatarTile } from '../../../bots/BotAvatar'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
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

function LiveRate({ read }: { read: (now: number) => number | null }): React.JSX.Element | null {
  const value = useNowSnapshot(1000, read)
  const t = useTranslate()
  return value ? (
    <span
      className="truncate text-xs"
      title={t('components.native-chat.status.liveRateHint', 'Estimated from recent reply text')}
    >
      {t('components.native-chat.status.liveRate', '≈{{value0}} tok/s live', {
        value0: String(value)
      })}
    </span>
  ) : null
}

/** Run the clock beneath the prompt; after settlement its duration toggles turn details. */
export function NativeChatWorkingStatus({
  bot,
  pendingLabel,
  startedAt,
  workedSeconds,
  readRate,
  averageTokensPerSecond,
  verdict,
  expanded = false,
  onToggleExpanded,
  actions,
  joinsBelow = false
}: {
  bot?: BotChatIdentity | null
  pendingLabel?: string
  startedAt: number | null
  workedSeconds?: number | null
  readRate?: (now: number) => number | null
  averageTokensPerSecond?: number
  verdict?: AgentTurnOutcome
  expanded?: boolean
  onToggleExpanded?: () => void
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
  const identity = bot ? (
    <span role="img" aria-label={bot.name} className="mr-1 shrink-0">
      <BotAvatarTile
        src={bot.src}
        outfit={bot.outfit}
        fallback={bot.fallback}
        className="size-6 text-xs"
      />
    </span>
  ) : null
  // `tabular-nums`: the live clock reflows its own label every second otherwise.
  const className = cn(
    'flex min-h-6 items-center gap-1 text-sm text-chat-foreground-faint tabular-nums',
    !actions && joinsBelow && '-mb-2'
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
  const average =
    !active && verdict === 'success' && averageTokensPerSecond
      ? t('components.native-chat.status.turnRate', '{{value0}} tok/s avg', {
          value0: String(averageTokensPerSecond)
        })
      : null
  const content = (
    <>
      {identity}
      {bot?.showName ? <span className="mr-1 text-chat-foreground">{bot.name}</span> : null}
      <span>{label}</span>
      {caret}
      {active && readRate ? (
        <LiveRate read={readRate} />
      ) : average ? (
        <span
          className="truncate text-xs"
          title={t(
            'components.native-chat.status.turnRateHint',
            'Output over the whole turn, including waits'
          )}
        >
          {average}
        </span>
      ) : null}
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
          'w-full text-left hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
        )}
        aria-label={[bot?.name, (bot || average) && label, average, detailsLabel]
          .filter(Boolean)
          .join(', ')}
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
  return actions ? (
    <div className={cn('flex min-h-6 items-center gap-2', joinsBelow && '-mb-2')}>
      <div className="min-w-0 flex-1">{line}</div>
      {actions}
    </div>
  ) : (
    line
  )
}
