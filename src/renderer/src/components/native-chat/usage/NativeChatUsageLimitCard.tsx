import { useLayoutEffect, useRef, useState } from 'react'
import { Check, Clock } from 'lucide-react'
import { GaugeMaxIcon } from '@/components/icons/GaugeMaxIcon'
import { toast } from 'sonner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { validResetAt } from '@/components/status-bar/usage/usage-reset-caption'
import { NativeChatDockJoinedCardFrame } from '../pane/dock/native-chat-dock-joined-card'
import type { NativeChatTextBlock } from '../../../../../shared/native-chat/native-chat-types'
import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { formatUsageLimitResetClock } from '../../../../../shared/agent-session/failures/agent-session-usage-limit'
import { sayAgentSessionFailureTranslated } from '../messages/notices/agent-session-failure-words-text'
import { useNativeChatOrcaStopView } from '../messages/notices/native-chat-orca-stop-context'
import { ProviderFrameRow } from '../messages/diagnostics/NativeChatProviderDetails'
import { NativeChatInterruptedContinueButton } from './NativeChatInterruptedContinue'
import { useNativeChatUsageLimitActions } from './NativeChatUsageLimitActions'
import {
  openUsageLimitContinueSetting,
  turnOnUsageLimitAutoContinue,
  type NativeChatUsageLimitAutoContinueState
} from './native-chat-usage-limit-auto-continue-setting'
import { useUsageLimitContinueClock } from './use-usage-limit-continue-clock'
import { USAGE_LIMIT_COPY_CAP, usageLimitCopyText } from './native-chat-usage-limit-copy-text'
import { usageLimitRowWords, type UsageLimitPhase } from './native-chat-usage-limit-row-words'
import {
  restoreUsageLimitFocus,
  UsageLimitFocusSlot,
  UsageLimitMoreMenu,
  UsageLimitToolButton,
  type UsageLimitMoreItem,
  type UsageLimitPendingFocus
} from './NativeChatUsageLimitRowControls'

const AUTO_CONTINUE_OFF: NativeChatUsageLimitAutoContinueState = { kind: 'off' }

type ScheduledAutoContinue = Extract<NativeChatUsageLimitAutoContinueState, { kind: 'scheduled' }>

async function copyUsageLimitError(
  block: NativeChatTextBlock,
  summary: string,
  detail: string | undefined,
  t: Translate
): Promise<void> {
  const frame = block.providerFrame
  const text = usageLimitCopyText({
    sentence: summary,
    detail,
    ...(frame
      ? {
          frame: {
            provider: frame.provider,
            summary: frame.kind,
            head: frame.payload.head,
            ...(frame.payload.truncated
              ? {
                  truncatedNote: t(
                    'components.native-chat.notices.truncatedResponse',
                    'Provider response truncated (original size: {{bytes}} bytes).',
                    { bytes: frame.payload.byteLength }
                  )
                }
              : {})
          }
        }
      : {}),
    copyNote: t(
      'components.native-chat.usageLimitActions.copyTruncated',
      'Copied text was shortened to fit {{count}} characters.',
      { count: USAGE_LIMIT_COPY_CAP }
    )
  })
  try {
    await window.api.ui.writeClipboardText(text)
  } catch {
    toast.error(
      t('components.native-chat.usageLimitActions.copyFailed', "Couldn't copy the error.")
    )
  }
}

function AutoContinueTool({
  auto,
  autoTime,
  disabled = false
}: {
  auto: NativeChatUsageLimitAutoContinueState
  autoTime: string | null
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const settingOn = useAppStore(
    (state) => state.settings?.nativeChatAutoContinueAfterUsageLimit === true
  )
  if (auto.kind === 'scheduled') {
    return (
      <UsageLimitToolButton
        label={t(
          'components.native-chat.usageLimitActions.cancelAt',
          "Don't continue at {{time}}",
          { time: autoTime }
        )}
        pressed
        disabled={disabled || auto.cancelDisabled}
        onClick={auto.cancel}
      >
        <Clock className="size-3.5" />
      </UsageLimitToolButton>
    )
  }
  // Off with the setting off: the clock turns it on here, and the host schedules this chat. The
  // host also says off for a chat it can't continue while the setting is on; that opens Settings.
  if (auto.kind === 'off' && !settingOn) {
    return (
      <UsageLimitToolButton
        label={t(
          'components.native-chat.usageLimitActions.turnOnAutoContinue',
          'Auto-continue on reset'
        )}
        pressed={false}
        disabled={disabled}
        onClick={turnOnUsageLimitAutoContinue}
      >
        <Clock className="size-3.5" />
      </UsageLimitToolButton>
    )
  }
  return (
    <UsageLimitToolButton
      label={
        auto.kind === 'cancelled'
          ? t(
              'components.native-chat.usageLimitActions.wontContinue',
              "Won't continue automatically"
            )
          : t(
              'components.native-chat.usageLimitActions.autoContinueSettings',
              'Auto-continue settings'
            )
      }
      disabled={disabled}
      onClick={openUsageLimitContinueSetting}
    >
      <Clock className="size-3.5" />
    </UsageLimitToolButton>
  )
}

function formatCardClock(at: number, copyKey: string): string {
  const locale = getIntlLocaleForCopy(copyKey)
  return formatUsageLimitResetClock(at, undefined, locale, {
    hour24: locale.toLowerCase().startsWith('zh')
  })
}

export type UsageLimitCardProps = {
  block: NativeChatTextBlock
  failure: AgentSessionFailureFact
  agentName?: string
  /** The failure's diagnostic text, when it adds to the card's words. */
  detail?: string
  /** False while Continue is in flight or send is temporarily blocked; keeps card visible with controls disabled. */
  actionable?: boolean
  /** True while the card is leaving; closes portalled menus cleanly without return-focus races. */
  closing?: boolean
}

/** The usage-limit card: one row on top of the dock's last box. */
export function NativeChatUsageLimitCard({
  block,
  failure,
  agentName,
  detail,
  actionable = true,
  closing = false,
  onSummary
}: UsageLimitCardProps & { onSummary: (summary: string) => void }): React.JSX.Element {
  const t = useTranslate()
  const view = useNativeChatOrcaStopView()
  const actions = useNativeChatUsageLimitActions()
  const limit = failure.kind === 'usageLimitReached' ? failure.usageLimit : undefined
  // When Continue applies: the provider's reset, or earlier once the chat moved accounts.
  const manualAt = validResetAt(view.usageLimitContinueAt ?? limit?.resetsAt) ?? undefined
  const passed = useUsageLimitContinueClock(manualAt)
  // Continue can apply before the provider's reset (an account switch); only the reset itself
  // says the agent has usage again. Its own wake runs only when it is a different moment.
  const resetAt = validResetAt(limit?.resetsAt) ?? undefined
  const resetIsManual = resetAt === manualAt
  const resetPassedAlone = useUsageLimitContinueClock(resetIsManual ? undefined : resetAt)
  const usageAgain = resetIsManual ? passed : resetPassedAlone
  const auto = view.usageLimitAutoContinue ?? null
  // This machine's setting configures only its own chats: a remote host offers just a published
  // schedule to cancel, and a local host without the feature offers nothing.
  const localSetting = !view.remoteHost && view.usageLimitAutoContinueUnavailable !== true
  const scheduled: ScheduledAutoContinue | null = auto?.kind === 'scheduled' ? auto : null
  const clockAuto: NativeChatUsageLimitAutoContinueState | null = view.remoteHost
    ? scheduled
    : localSetting
      ? (auto ?? AUTO_CONTINUE_OFF)
      : null
  const phase: UsageLimitPhase = manualAt === undefined ? 'unknown' : passed ? 'ready' : 'waiting'
  const autoTime = scheduled
    ? formatCardClock(scheduled.resetsAt, 'components.native-chat.usageLimitActions.autoAt')
    : null
  const manualTime =
    manualAt === undefined
      ? null
      : formatCardClock(manualAt, 'components.native-chat.usageLimitActions.backAt')
  const sameTime = scheduled !== null && scheduled.resetsAt === manualAt
  const words = usageLimitRowWords(
    {
      phase,
      usageAgain,
      agent: agentName ?? sayAgentSessionFailureTranslated('theAgent', {}),
      // The cause and window, without a reset clause: the status sentences carry the times.
      sentence: agentSessionFailureSentence(
        failure,
        'row',
        { agentName },
        sayAgentSessionFailureTranslated
      ),
      auto,
      manualTime,
      autoTime,
      sameTime,
      ...(view.usageLimitLimitedAccount !== undefined
        ? { limitedAccount: view.usageLimitLimitedAccount }
        : {})
    },
    t
  )
  useLayoutEffect(() => {
    onSummary(words.summary)
  }, [onSummary, words.summary])

  const [detailsShown, setDetailsShown] = useState(false)
  const hasDetails = Boolean(block.providerFrame || detail)
  const moreRef = useRef<HTMLButtonElement>(null)
  const slotRef = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<UsageLimitPendingFocus>(null)
  const slotKey = phase === 'ready' ? 'continue' : 'tools'
  useLayoutEffect(() => {
    const pending = pendingFocus.current
    pendingFocus.current = null
    if (pending !== null) {
      restoreUsageLimitFocus(pending === 'slot' ? slotRef.current : null, moreRef.current)
    }
  }, [slotKey, detailsShown])

  const moreItems: UsageLimitMoreItem[] = [
    ...(actions?.handOff
      ? [
          {
            key: 'handOff',
            label: actions.preparing
              ? t(
                  'components.native-chat.usageLimitActions.handOffPreparing',
                  'Preparing hand off…'
                )
              : t('components.native-chat.usageLimitActions.handOff', 'Hand off to agent'),
            disabled: !actionable || actions.disabled,
            onSelect: actions.handOff
          }
        ]
      : []),
    ...(hasDetails
      ? [
          {
            key: 'details',
            label: detailsShown
              ? t('components.native-chat.usageLimitActions.hideDetails', 'Hide details')
              : t('components.native-chat.usageLimitActions.showDetails', 'Show details'),
            onSelect: () => setDetailsShown((shown) => !shown)
          }
        ]
      : []),
    {
      key: 'copy',
      label: t('components.native-chat.usageLimitActions.copyError', 'Copy error'),
      onSelect: () => void copyUsageLimitError(block, words.summary, detail, t)
    },
    // Ready hides the clock/time; when an auto-continue is still scheduled, More offers Cancel without a time.
    ...(scheduled && phase === 'ready'
      ? [
          {
            key: 'cancel',
            label: t(
              'components.native-chat.usageLimitActions.dontAutoContinue',
              "Don't auto-continue"
            ),
            disabled: !actionable || scheduled.cancelDisabled,
            onSelect: scheduled.cancel
          }
        ]
      : []),
    // In waiting, the pressed clock cancels when both times agree; otherwise More names the later one.
    ...(scheduled && phase === 'waiting' && !sameTime
      ? [
          {
            key: 'cancel',
            label: t(
              'components.native-chat.usageLimitActions.cancelAt',
              "Don't continue at {{time}}",
              { time: autoTime }
            ),
            disabled: !actionable || scheduled.cancelDisabled,
            onSelect: scheduled.cancel
          }
        ]
      : []),
    ...(localSetting && (phase === 'waiting' || phase === 'ready')
      ? [
          {
            key: 'settings',
            label: t(
              'components.native-chat.usageLimitActions.settingsMenu',
              'Auto-continue settings…'
            ),
            onSelect: openUsageLimitContinueSetting
          }
        ]
      : [])
  ]

  const shownClockAuto =
    phase === 'waiting' ? clockAuto : phase === 'unknown' && scheduled ? scheduled : null

  return (
    <NativeChatDockJoinedCardFrame data-native-chat-usage-card="">
      <div className="flex min-h-8 items-center gap-2 py-[5px] pr-2.5 pl-3.5">
        {phase === 'ready' ? (
          <Check aria-hidden="true" className="size-3.5 shrink-0 text-status-success" />
        ) : (
          <GaugeMaxIcon className="size-3.5 shrink-0 text-status-warning-text" />
        )}
        <div
          aria-hidden="true"
          className="min-w-0 flex-1 truncate leading-tight @max-[300px]:whitespace-normal"
        >
          <span className="font-semibold text-chat-foreground @max-[300px]:block @max-[300px]:truncate">
            {words.title}
          </span>
          {words.subline ? (
            <span className="ml-1.5 text-chat-foreground-faint tabular-nums @max-[300px]:ml-0 @max-[300px]:block @max-[300px]:truncate">
              {words.subline}
            </span>
          ) : null}
        </div>
        <div ref={slotRef} className="flex shrink-0 items-center gap-0.5">
          <UsageLimitFocusSlot key={slotKey} pendingFocus={pendingFocus}>
            {slotKey === 'tools' ? (
              <>
                {actions?.account ? <span className="contents">{actions.account}</span> : null}
                {shownClockAuto ? (
                  // Locally, a host still loading or yet to publish offers the setting as "off".
                  <AutoContinueTool
                    auto={shownClockAuto}
                    autoTime={autoTime}
                    disabled={!actionable}
                  />
                ) : null}
              </>
            ) : (
              <NativeChatInterruptedContinueButton
                onContinue={view.continueUsageLimit}
                disabled={!actionable || view.usageLimitContinueDisabled}
                explanation={t(
                  'components.native-chat.interruptedContinue.usageLimitExplanation',
                  'Asks the agent to continue where it left off. Use it once the limit resets.'
                )}
              />
            )}
          </UsageLimitFocusSlot>
          <UsageLimitMoreMenu triggerRef={moreRef} items={moreItems} closing={closing} />
        </div>
      </div>
      {hasDetails && detailsShown ? (
        <div className="px-1.5 pb-1.5">
          <ProviderFrameRow
            block={block}
            detail={detail}
            summary={t('components.native-chat.notices.details', 'Details')}
            bodyClassName="[overflow-wrap:anywhere]"
            open
            onOpenChange={(open, details) => {
              if (open) {
                return
              }
              if (details.contains(document.activeElement)) {
                pendingFocus.current = 'more'
              }
              setDetailsShown(false)
            }}
          />
        </div>
      ) : null}
    </NativeChatDockJoinedCardFrame>
  )
}
