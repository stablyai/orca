import { useLayoutEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { GaugeMaxIcon } from '@/components/icons/GaugeMaxIcon'
import { Collapse } from '@/components/ui/collapse'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getIntlLocaleForCopy, systemHourCycle } from '@/i18n/i18n'
import { validResetAt } from '@/components/status-bar/usage/usage-reset-caption'
import { NativeChatDockJoinedCardFrame } from '../pane/dock/native-chat-dock-joined-card'
import type { NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  formatUsageLimitResetClock,
  isUsageLimitResetToday,
  usageLimitModelFamily
} from '#shared/agent-session/failures/agent-session-usage-limit'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import {
  useNativeChatOrcaStopView,
  type NativeChatOrcaStopView
} from '../messages/notices/native-chat-orca-stop-context'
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
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { cn } from '@/lib/class-names'
import {
  restoreUsageLimitFocus,
  UsageLimitAutoContinueTool,
  UsageLimitFocusSlot,
  UsageLimitMoreMenu,
  usePickedAccountSwitcher,
  usePickedResumeItems,
  type UsageLimitMoreItem,
  type UsageLimitPendingFocus
} from './NativeChatUsageLimitRowControls'
import { UsageLimitAutoSwitchButton } from './NativeChatUsageLimitAutoSwitchButton'

const AUTO_CONTINUE_OFF: NativeChatUsageLimitAutoContinueState = { kind: 'off' }

type ScheduledAutoContinue = Extract<NativeChatUsageLimitAutoContinueState, { kind: 'scheduled' }>

async function copyUsageLimitError(
  block: NativeChatTextBlock,
  summary: string,
  detail: string | undefined,
  t: Translate
): Promise<void> {
  const text = usageLimitNoticeCopyText(block, summary, detail, t)
  await copyClipboardText({
    text,
    failureMessage: t(
      'components.native-chat.usageLimitActions.copyFailed',
      "Couldn't copy the error."
    )
  })
}

function formatCardClock(at: number, copyKey: string, short = false): string {
  const locale = getIntlLocaleForCopy(copyKey)
  return formatUsageLimitResetClock(at, undefined, locale, {
    hour24: locale.toLowerCase().startsWith('zh') && systemHourCycle !== 'h12',
    short
  })
}

type UsageLimitCardProps = {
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

/** What the card stands for now, and which of its times still say something. */
function useUsageLimitCardPhase(
  view: Pick<NativeChatOrcaStopView, 'usageLimitPick' | 'usageLimitLimitedAccount'>,
  manualAt: number | undefined,
  passed: boolean,
  scheduled: ScheduledAutoContinue | null,
  secondaryWakeAt: number | undefined,
  resetPassedAlone: boolean
) {
  const pick = view.usageLimitPick ?? null
  const pickAt = pick ? scheduled?.resetsAt : undefined
  const reuseManual = pickAt !== undefined && pickAt === manualAt
  const reuseSecondary = !reuseManual && pickAt !== undefined && pickAt === secondaryWakeAt
  // A picked account's try that is due goes out any moment, so its time is no longer news.
  const pickClockPassed = useUsageLimitContinueClock(
    reuseManual || reuseSecondary ? undefined : pickAt
  )
  const pickedTryDue = reuseManual ? passed : reuseSecondary ? resetPassedAlone : pickClockPassed
  const timed: UsageLimitPhase = manualAt === undefined ? 'unknown' : passed ? 'ready' : 'waiting'
  const phase: UsageLimitPhase = pick ? 'picked' : timed
  return {
    pick,
    phase,
    limitedAccount: pick ? undefined : view.usageLimitLimitedAccount,
    timedAuto: pickedTryDue ? null : scheduled,
    showsDay: phase === 'waiting' || (phase !== 'ready' && scheduled !== null)
  }
}

/** Whether More names the time it cancels; a waiting card's own clock may already do that. */
const cancelsAtTime = (phase: UsageLimitPhase, timed: boolean, clockDoesNot: boolean): boolean =>
  (phase === 'picked' && timed) || (phase === 'waiting' && clockDoesNot)

function continueExplanation(
  pick: NativeChatOrcaStopView['usageLimitPick'],
  t: Translate
): string | null {
  if (!pick) {
    return t(
      'components.native-chat.interruptedContinue.usageLimitExplanation',
      'Asks the agent to continue where it left off. Use it once the limit resets.'
    )
  }
  return pick.account
    ? t('components.native-chat.interruptedContinue.continuesWith', 'Continues with {{account}}', {
        account: pick.account
      })
    : null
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
  // says the limit has reset. Also wake on local day/zone changes for schedule-only cards.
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
  const { pick, phase, limitedAccount, timedAuto, showsDay } = useUsageLimitCardPhase(
    view,
    manualAt,
    passed,
    scheduled,
    secondaryWakeAt,
    resetPassedAlone
  )
  // Only a waiting card, or a schedule without a known reset, shows a day-relative time.
  useUsageLimitLocalDay(showsDay)
  const autoToday = scheduled ? isUsageLimitResetToday(scheduled.resetsAt) : true
  const manualToday = manualAt === undefined ? true : isUsageLimitResetToday(manualAt)
  const autoCopyKey = autoToday
    ? 'components.native-chat.usageLimitActions.autoAt'
    : 'components.native-chat.usageLimitActions.autoOn'
  const manualCopyKey = manualToday
    ? 'components.native-chat.usageLimitActions.backAt'
    : 'components.native-chat.usageLimitActions.backOn'
  const autoTime = timedAuto ? formatCardClock(timedAuto.resetsAt, autoCopyKey, true) : null
  const autoTooltipTime = timedAuto ? formatCardClock(timedAuto.resetsAt, autoCopyKey) : null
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
  const modelFamily = usageLimitModelFamily(limit)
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
      limitedAccount,
      window: limit?.window,
      ...(limit?.window === 'weeklyModel'
        ? { modelLimit: modelFamily ? { family: modelFamily } : {} }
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
  const slotKey = phase === 'ready' || pick ? 'continue' : 'tools'
  useLayoutEffect(() => {
    const pending = pendingFocus.current
    pendingFocus.current = null
    if (pending !== null) {
      restoreUsageLimitFocus(pending === 'slot' ? slotRef.current : null, moreRef.current)
    }
  }, [slotKey, detailsShown, pick?.spent])

  const shownClockAuto =
    phase === 'waiting' ? clockAuto : phase === 'unknown' && scheduled ? scheduled : null
  const canAutoSwitch = Boolean(actions?.canAutoSwitch && localSetting && shownClockAuto !== null)
  // Codex gets one plain Auto-switch toggle in place of the clock and its switch-or-reset menu.
  const autoSwitchButton = canAutoSwitch && actions?.showAutoSwitchLabel === true
  const showResumeMenu = canAutoSwitch && !autoSwitchButton

  const { switcherRef, onMoreOpen, items: switcherItems } = usePickedAccountSwitcher()
  const resumeItems = usePickedResumeItems(auto, {
    agent: actions?.agent,
    // Without a first reset Orca has no time to go back to.
    shown: phase === 'picked' && localSetting && resetAt !== undefined,
    disabled: !actionable
  })
  const moreItems: UsageLimitMoreItem[] = [
    ...switcherItems,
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
    ...(scheduled && (phase === 'ready' || !timedAuto)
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
    // When the clock opens the switch-or-reset menu, cancel lives inside that menu instead; with
    // Auto-switch in the clock's place, More always carries it.
    ...(scheduled &&
    cancelsAtTime(phase, timedAuto !== null, (!sameTime || autoSwitchButton) && !showResumeMenu)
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
    ...resumeItems,
    ...(localSetting && phase !== 'unknown'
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
        data-wrap={autoSwitchButton}
        className="flex min-h-8 items-center gap-2 py-[5px] pr-2.5 pl-3.5 @max-[360px]:data-[wrap=true]:flex-wrap @max-[360px]:data-[wrap=true]:gap-y-0.5"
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
          <span
            className={cn(
              'max-w-full font-semibold text-chat-foreground',
              phase === 'ready' ? 'text-balance wrap-anywhere' : 'truncate'
            )}
          >
            {words.title}
          </span>
          {words.subline ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  className={
                    limitedAccount === undefined && !pick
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
          ) : null}
        </div>
        <div
          ref={slotRef}
          className={
            autoSwitchButton
              ? 'flex min-w-0 max-w-1/2 items-center gap-0.5 @max-[360px]:contents @max-[360px]:*:first:order-last @max-[360px]:*:first:basis-full @max-[360px]:*:first:pl-4'
              : 'flex shrink-0 items-center gap-0.5'
          }
        >
          <UsageLimitFocusSlot key={slotKey} pendingFocus={pendingFocus}>
            {slotKey === 'tools' ? (
              <>
                {actions?.account ? <span className="contents">{actions.account}</span> : null}
                {autoSwitchButton && shownClockAuto ? (
                  <UsageLimitAutoSwitchButton
                    auto={shownClockAuto}
                    agent={actions?.agent}
                    disabled={!actionable}
                  />
                ) : shownClockAuto ? (
                  // Locally, a host still loading or yet to publish offers the setting as "off".
                  <UsageLimitAutoContinueTool
                    auto={shownClockAuto}
                    autoTime={cancelAutoTime ?? autoTime}
                    ownResetTime={ownResetTime}
                    canAutoSwitch={showResumeMenu}
                    agent={actions?.agent}
                    disabled={!actionable}
                    closing={closing}
                    portalOwnerId={portalOwnerId}
                  />
                ) : null}
              </>
            ) : (
              <>
                {/* A full account may still be swapped for a third one from here. */}
                {pick?.spent && actions?.account ? (
                  <UsageLimitFocusSlot pendingFocus={pendingFocus}>
                    <span
                      ref={switcherRef}
                      className="flex @max-[360px]:not-has-[:focus-visible]:sr-only"
                    >
                      {actions.account}
                    </span>
                  </UsageLimitFocusSlot>
                ) : null}
                <NativeChatInterruptedContinueButton
                  onContinue={view.continueUsageLimit}
                  disabled={!actionable || view.usageLimitContinueDisabled}
                  explanation={continueExplanation(pick, t)}
                />
              </>
            )}
          </UsageLimitFocusSlot>
          <UsageLimitMoreMenu
            triggerRef={moreRef}
            items={moreItems}
            onOpen={onMoreOpen}
            closing={closing}
            portalOwnerId={portalOwnerId}
          />
        </div>
      </div>
      {hasDetails ? (
        <Collapse open={detailsShown}>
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
        </Collapse>
      ) : null}
    </NativeChatDockJoinedCardFrame>
  )
}
