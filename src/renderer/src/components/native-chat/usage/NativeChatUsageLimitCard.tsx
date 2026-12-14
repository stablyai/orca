import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Check } from 'lucide-react'
import { GaugeMaxIcon } from '@/components/icons/GaugeMaxIcon'
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { validResetAt } from '@/components/status-bar/usage/usage-reset-caption'
import { NativeChatDockJoinedCardFrame } from '../pane/dock/native-chat-dock-joined-card'
import type { NativeChatTextBlock } from '../../../../../shared/native-chat/native-chat-types'
import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  formatUsageLimitResetClock,
  isUsageLimitResetToday
} from '../../../../../shared/agent-session/failures/agent-session-usage-limit'
import { sayAgentSessionFailureTranslated } from '../messages/notices/agent-session-failure-words-text'
import { useNativeChatOrcaStopView } from '../messages/notices/native-chat-orca-stop-context'
import { ProviderFrameRow } from '../messages/diagnostics/NativeChatProviderDetails'
import { NativeChatInterruptedContinueButton } from './NativeChatInterruptedContinue'
import { useNativeChatUsageLimitActions } from './native-chat-usage-limit-actions-context'
import {
  openUsageLimitContinueSetting,
  type NativeChatUsageLimitAutoContinueState
} from './native-chat-usage-limit-auto-continue-setting'
import { useUsageLimitContinueClock, useUsageLimitLocalDay } from './use-usage-limit-continue-clock'
import { usageLimitNoticeCopyText } from './native-chat-usage-limit-copy-text'
import { usageLimitRowWords, type UsageLimitPhase } from './native-chat-usage-limit-row-words'
import {
  restoreUsageLimitFocus,
  UsageLimitAutoContinueTool,
  UsageLimitMoreMenu,
  type UsageLimitMoreItem,
  type UsageLimitPendingFocus
} from './NativeChatUsageLimitRowControls'

/** Holds the swappable controls; asks for focus to move on when it leaves while it (or a menu it
 *  opened) had focus. */
function UsageLimitFocusSlot({
  pendingFocus,
  labeled,
  children
}: {
  labeled?: boolean
  pendingFocus: RefObject<UsageLimitPendingFocus>
  children: ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  // React focus events bubble through portals, so a focused account-menu item counts as inside.
  const ownsFocus = useRef(false)
  useLayoutEffect(() => {
    const element = ref.current
    return () => {
      if (ownsFocus.current || element?.contains(document.activeElement)) {
        pendingFocus.current = 'slot'
      }
    }
  }, [pendingFocus])
  return (
    <div
      ref={ref}
      className={
        labeled
          ? 'flex min-w-0 @max-[360px]:order-last @max-[360px]:basis-full @max-[360px]:pl-4'
          : 'flex shrink-0 items-center gap-0.5'
      }
      onFocus={() => {
        ownsFocus.current = true
      }}
      onBlur={() => {
        ownsFocus.current = false
      }}
    >
      {children}
    </div>
  )
}

const AUTO_CONTINUE_OFF: NativeChatUsageLimitAutoContinueState = { kind: 'off' }

type ScheduledAutoContinue = Extract<NativeChatUsageLimitAutoContinueState, { kind: 'scheduled' }>

async function copyUsageLimitError(
  block: NativeChatTextBlock,
  summary: string,
  detail: string | undefined,
  t: Translate
): Promise<void> {
  const text = usageLimitNoticeCopyText(block, summary, detail, t)
  try {
    await window.api.ui.writeClipboardText(text)
  } catch {
    toast.error(
      t('components.native-chat.usageLimitActions.copyFailed', "Couldn't copy the error.")
    )
  }
}

function formatCardClock(at: number, copyKey: string, short = false): string {
  const locale = getIntlLocaleForCopy(copyKey)
  return formatUsageLimitResetClock(at, undefined, locale, {
    hour24: locale.toLowerCase().startsWith('zh'),
    short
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
  /** Instance id stamped onto the card's portalled More menu for multi-pane focus ownership. */
  portalOwnerId?: string
}

/** The usage-limit card: one row on top of the dock's last box. */
export function NativeChatUsageLimitCard({
  block,
  failure,
  agentName,
  detail,
  actionable = true,
  closing = false,
  portalOwnerId,
  onSummary
}: UsageLimitCardProps & { onSummary: (summary: string) => void }): React.JSX.Element {
  const t = useTranslate()
  const view = useNativeChatOrcaStopView()
  const actions = useNativeChatUsageLimitActions()
  const limit = failure.kind === 'usageLimitReached' ? failure.usageLimit : undefined
  const auto = view.usageLimitAutoContinue ?? null
  const scheduled: ScheduledAutoContinue | null = auto?.kind === 'scheduled' ? auto : null
  // When Continue applies: the provider's reset, or earlier once the chat moved accounts.
  const manualAt = validResetAt(view.usageLimitContinueAt ?? limit?.resetsAt) ?? undefined
  const passed = useUsageLimitContinueClock(manualAt)
  // Continue can apply before the provider's reset (an account switch); only the reset itself
  // says the agent has usage again. Also wake on local day/zone changes for schedule-only cards.
  const resetAt = validResetAt(limit?.resetsAt) ?? undefined
  const resetIsManual = resetAt === manualAt
  const secondaryWakeAt =
    manualAt === undefined ? scheduled?.resetsAt : resetIsManual ? undefined : resetAt
  const resetPassedAlone = useUsageLimitContinueClock(secondaryWakeAt)
  const usageAgain = resetIsManual ? passed : resetAt !== undefined && resetPassedAlone
  // This machine's setting configures only its own chats: a remote host offers just a published
  // schedule to cancel, and a local host without the feature offers nothing.
  const localSetting = !view.remoteHost && view.usageLimitAutoContinueUnavailable !== true
  const clockAuto: NativeChatUsageLimitAutoContinueState | null = view.remoteHost
    ? scheduled
    : localSetting
      ? (auto ?? AUTO_CONTINUE_OFF)
      : null
  const phase: UsageLimitPhase = manualAt === undefined ? 'unknown' : passed ? 'ready' : 'waiting'
  const limitedAccount = view.usageLimitLimitedAccount
  // Only a waiting card, or an unknown reset with a schedule, shows a day-relative time.
  useUsageLimitLocalDay(phase === 'waiting' || (phase === 'unknown' && scheduled !== null))
  const autoToday = scheduled ? isUsageLimitResetToday(scheduled.resetsAt) : true
  const manualToday = manualAt === undefined ? true : isUsageLimitResetToday(manualAt)
  const autoCopyKey = autoToday
    ? 'components.native-chat.usageLimitActions.autoAt'
    : 'components.native-chat.usageLimitActions.autoOn'
  const manualCopyKey = manualToday
    ? 'components.native-chat.usageLimitActions.backAt'
    : 'components.native-chat.usageLimitActions.backOn'
  const autoTime = scheduled ? formatCardClock(scheduled.resetsAt, autoCopyKey, true) : null
  const autoTooltipTime = scheduled ? formatCardClock(scheduled.resetsAt, autoCopyKey) : null
  const cancelAutoTime = scheduled
    ? formatCardClock(scheduled.resetsAt, 'components.native-chat.usageLimitActions.cancelAt')
    : null
  const ownResetTime =
    resetAt === undefined
      ? null
      : formatCardClock(resetAt, 'components.native-chat.usageLimitActions.resumeOnResetAt', true)
  const manualTime = manualAt === undefined ? null : formatCardClock(manualAt, manualCopyKey, true)
  const manualTooltipTime = manualAt === undefined ? null : formatCardClock(manualAt, manualCopyKey)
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
      manualToday,
      manualFullTime: manualTooltipTime,
      formatManualFullTime:
        manualAt === undefined ? undefined : (copyKey) => formatCardClock(manualAt, copyKey),
      autoTime,
      autoToday,
      autoFullTime: autoTooltipTime,
      formatAutoFullTime: scheduled
        ? (copyKey) => formatCardClock(scheduled.resetsAt, copyKey)
        : undefined,
      sameTime,
      actionable,
      limitedAccount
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

  const shownClockAuto =
    phase === 'waiting' ? clockAuto : phase === 'unknown' && scheduled ? scheduled : null
  const showResumeMenu = Boolean(actions?.canAutoSwitch && localSetting && shownClockAuto !== null)

  const labeled = showResumeMenu && actions?.showAutoSwitchLabel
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
    // When the clock opens the switch-or-reset menu, cancel lives inside that menu instead.
    ...(scheduled && phase === 'waiting' && !sameTime && !showResumeMenu
      ? [
          {
            key: 'cancel',
            label: t(
              'components.native-chat.usageLimitActions.cancelAt',
              "Don't continue at {{time}}",
              { time: cancelAutoTime }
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

  return (
    <NativeChatDockJoinedCardFrame data-native-chat-usage-card="">
      <div
        data-labeled={labeled}
        className="flex min-h-8 items-center gap-2 py-[5px] pr-2.5 pl-3.5 @max-[360px]:data-[labeled=true]:flex-wrap @max-[360px]:data-[labeled=true]:gap-y-0.5"
      >
        {phase === 'ready' ? (
          <Check aria-hidden="true" className="size-3.5 shrink-0 text-status-success" />
        ) : (
          <GaugeMaxIcon className="size-3.5 shrink-0 text-status-warning-text" />
        )}
        <div
          aria-hidden="true"
          className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 leading-tight"
        >
          <span className="max-w-full truncate font-semibold text-chat-foreground">
            {words.title}
          </span>
          {words.subline ? (
            words.sublineTooltip ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className={
                      limitedAccount === undefined
                        ? 'min-w-0 whitespace-nowrap text-chat-foreground-faint tabular-nums'
                        : 'min-w-0 text-chat-foreground-faint tabular-nums'
                    }
                  >
                    {words.subline}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {words.sublineTooltip}
                </TooltipContent>
              </Tooltip>
            ) : (
              <span
                className={
                  limitedAccount === undefined
                    ? 'min-w-0 whitespace-nowrap text-chat-foreground-faint tabular-nums'
                    : 'min-w-0 text-chat-foreground-faint tabular-nums'
                }
              >
                {words.subline}
              </span>
            )
          ) : null}
        </div>
        <div
          ref={slotRef}
          className={
            labeled
              ? 'flex min-w-0 max-w-1/2 items-center gap-0.5 @max-[360px]:contents'
              : 'flex shrink-0 items-center gap-0.5'
          }
        >
          <UsageLimitFocusSlot labeled={labeled} key={slotKey} pendingFocus={pendingFocus}>
            {slotKey === 'tools' ? (
              <>
                {actions?.account ? <span className="contents">{actions.account}</span> : null}
                {shownClockAuto ? (
                  // Locally, a host still loading or yet to publish offers the setting as "off".
                  <UsageLimitAutoContinueTool
                    auto={shownClockAuto}
                    autoTime={cancelAutoTime ?? autoTime}
                    ownResetTime={ownResetTime}
                    canAutoSwitch={showResumeMenu}
                    labeled={labeled}
                    disabled={!actionable}
                    closing={closing}
                    portalOwnerId={portalOwnerId}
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
          <UsageLimitMoreMenu
            triggerRef={moreRef}
            items={moreItems}
            closing={closing}
            portalOwnerId={portalOwnerId}
          />
        </div>
      </div>
      {hasDetails && detailsShown ? (
        <div className="px-2 pb-1.5">
          <ProviderFrameRow
            block={block}
            detail={detail}
            showProvider={false}
            summary={t('components.native-chat.notices.details', 'Details')}
            summaryClassName="px-1.5"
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
