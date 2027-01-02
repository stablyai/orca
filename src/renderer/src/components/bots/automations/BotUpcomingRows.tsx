// The Automations section's rows: Look around, Tidy memory, automations and waits, one line each. The
// leading icon is the state (failed, can't run, running, paused), details sit in the hover card, and
// Pause/Resume, Run now and the row's other commands show on hover or focus. Folded, only trouble stays.
import { useLayoutEffect, useState } from 'react'
import { botTarget } from '@/lib/bot-hosts'
import {
  ArrowUpRight,
  CalendarClock,
  CirclePlay,
  Hourglass,
  Moon,
  Settings,
  Trash2,
  Zap
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useTranslate } from '@/i18n/use-translate'
import { hasAutomationSchedule } from '#shared/automation-event-triggers'
import { automationPausedBot } from '#shared/automations/automation-paused-bot'
import { stripLeadingWaitPrefix } from '#shared/automations/automation-wait-label'
import type { Bot } from '#shared/bot-types'
import type { UpNextState } from '#shared/bots/look-around/bot-look-around'
import { botTidyUp, formatTidyUpTime } from '#shared/bots/soul-memory/bot-tidy-up'
import {
  deleteAutomationForTarget,
  runAutomationNowForTarget,
  updateAutomationForTarget
} from '../../automations/hosts/automation-host-client'
import type { BotAutomationCardRow } from './bot-automation-card'
import {
  automationEnabled,
  botAutomationMembershipState,
  type AutomationEnabledOverride,
  type AutomationOverrideOwner,
  type BotAutomationMembership,
  type NormalAutomationCardRow
} from './bot-automation-row-membership'
import { openBotAutomation } from './bot-automation-open'
import { botAutomationWhen } from './bot-automation-when'
import { botErrorMessage } from '../core/bot-presentation'
import { useBotAccess } from '@/lib/bots/use-bot-member-limit'
import { botMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import { ranText, upcomingAt } from './bot-upcoming-copy'
import { waitRowDetail } from './bot-wait-copy'
import {
  BotPanelRow,
  BotRowMoreMenu,
  BotRowStateIcon,
  isBotRowTrouble,
  type BotRowMenuItem,
  type BotRowState
} from '../panel/BotPanelRow'
import { LookAroundRow } from '../look-around/BotLookAroundRow'
import {
  ICON,
  pausedState,
  pauseResume,
  PauseResumeButton,
  updateBotReporting
} from './bot-automation-row-controls'

function TidyUpRow({ bot, folded }: { bot: Bot; folded: boolean }): React.JSX.Element | null {
  // An older host lets a teammate pause it, not open its settings.
  const canOpen = useBotAccess(bot) !== 'use'
  const canPause = botMemberReason(bot) === null
  const t = useTranslate()
  if (folded) {
    return null
  }
  const setting = botTidyUp(bot)
  const rowState = pausedState(t, setting.on, bot.paused ? bot : null)
  const time = formatTidyUpTime(setting.at, (date, options) =>
    uiDateTimeFormat(options).format(date)
  )
  const toggle = pauseResume(t, setting.on, (on) => updateBotReporting(bot, { tidyUp: { on } }))
  return (
    <BotPanelRow
      rowKey="tidy-up"
      icon={<BotRowStateIcon state={rowState} kind={<Moon className={ICON} />} />}
      title={t('bots.upcoming.tidyUp', 'Tidy memory')}
      state={rowState?.label}
      dimmed={rowState !== null}
      card={{
        state: rowState,
        facts: [
          {
            text:
              setting.every === 'night'
                ? t('bots.upcoming.tidyEveryDayAfter', 'Every day after {{time}}', { time })
                : t('bots.upcoming.tidyEveryWeekAfter', 'Every 7 days after {{time}}', { time })
          }
        ]
      }}
      onOpen={canOpen ? () => openBotSettings(bot, 'tidy-up') : undefined}
      actions={
        canPause ? (
          <>
            <PauseResumeButton item={toggle} />
            <BotRowMoreMenu
              groups={[
                [toggle],
                canOpen
                  ? [
                      {
                        icon: <Settings />,
                        label: t('bots.upcoming.tidySettings', 'Tidy memory settings'),
                        onSelect: () => openBotSettings(bot, 'tidy-up')
                      }
                    ]
                  : []
              ]}
            />
          </>
        ) : undefined
      }
    />
  )
}

/** Delete on an automation row: its state while deleting, and how to ask for it. */
export type BotAutomationRowDeletion = {
  pending: boolean
  /** Keep a row that was in trouble at admission visible while folded and pending. */
  admittedAsTrouble: boolean
  /** Offline or deleting. */
  disabled: boolean
  request: () => void
  /** The visit and Activity authority showing this row; null before a read lands. */
  owner: AutomationOverrideOwner | null
  commitSaved: (rowKey: string, saved: AutomationEnabledOverride | null) => void
}

/** A click opens it on the Automations page, at its failed run if it failed. */
function AutomationRow({
  card,
  membership,
  now,
  folded,
  deletion
}: {
  card: NormalAutomationCardRow
  membership: BotAutomationMembership
  now: number
  folded: boolean
  deletion: BotAutomationRowDeletion | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const row = card.row
  const { automation } = row
  const { bot } = membership
  const [saving, setSaving] = useState(false)
  const [starting, setStarting] = useState(false)
  // The saved state until the list re-reads; a newer record from the host replaces it.
  const [saved, setSaved] = useState<AutomationEnabledOverride | null>(null)
  const commitSaved = deletion?.commitSaved
  const rowKey = card.key
  useLayoutEffect(() => {
    if (commitSaved && saved) {
      commitSaved(rowKey, saved)
      return () => commitSaved(rowKey, null)
    }
    return undefined
  }, [commitSaved, rowKey, saved])
  const owner = deletion?.owner ?? null
  const enabled = automationEnabled(automation, saved, owner)
  const membershipState = botAutomationMembershipState(card, membership, t, enabled)
  const nextAt =
    enabled && !automationPausedBot({ ...automation, enabled }, [bot]) ? card.nextAt : null
  const trouble = isBotRowTrouble(membershipState)
  const pending = deletion?.pending === true
  if (folded && !trouble && !(pending && deletion?.admittedAsTrouble)) {
    return null
  }
  const rowState: BotRowState | null = pending
    ? { kind: 'deleting', label: t('bots.automations.deleting', 'Deleting…') }
    : membershipState
  const when = botAutomationWhen(automation)
  const setEnabled = (next: boolean): void => {
    // Owned by what showed the row when asked: a reply after a re-pair cannot speak for the new one.
    const asked = owner
    const from = automation.updatedAt
    setSaving(true)
    void updateAutomationForTarget(automation, { enabled: next }, botTarget(bot))
      .then((updated) => setSaved(asked ? { enabled: updated.enabled, from, owner: asked } : null))
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setSaving(false))
  }
  const runNow = (): void => {
    setStarting(true)
    void runAutomationNowForTarget(automation, botTarget(bot))
      .then(() =>
        toast.message(
          t('auto.components.automations.AutomationsPage.a1bdb57008', 'Automation run queued.')
        )
      )
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setStarting(false))
  }
  const open = (): void =>
    openBotAutomation(bot.hostId, automation.id, card.failed ? (row.latestRunId ?? null) : null)
  const toggle = pauseResume(t, enabled, setEnabled, saving || pending)
  const deleteItem: BotRowMenuItem | null = deletion
    ? {
        icon: <Trash2 />,
        label: t('auto.components.automations.AutomationsPage.15e0bfb13b', 'Delete'),
        onSelect: deletion.request,
        disabled: deletion.disabled,
        variant: 'destructive'
      }
    : null
  const kind = hasAutomationSchedule(automation) ? (
    <CalendarClock className={ICON} />
  ) : (
    <Zap className={ICON} />
  )
  return (
    <BotPanelRow
      rowKey={card.key}
      icon={<BotRowStateIcon state={rowState} kind={kind} />}
      title={automation.name}
      state={rowState?.label}
      dimmed={rowState?.kind === 'paused'}
      // An event-only row has no next; one whose events won't fire still runs on its schedule.
      next={!pending && nextAt !== null ? { at: nextAt, now } : null}
      card={{
        state: rowState,
        facts: pending
          ? []
          : [
              nextAt !== null
                ? {
                    label: t('bots.automations.next', 'Next'),
                    text: `${upcomingAt(nextAt, now)} · ${when}`
                  }
                : { text: when },
              ...(card.mark?.kind === 'ran' ? [{ text: ranText(card.mark.at, now) }] : [])
            ]
      }}
      onOpen={open}
      contextMenu={deleteItem ? [deleteItem] : undefined}
      actions={
        <>
          <PauseResumeButton item={toggle} />
          <BotRowMoreMenu
            groups={[
              [
                {
                  icon: <CirclePlay />,
                  label: t('bots.automations.runNow', 'Run now'),
                  onSelect: runNow,
                  disabled: starting || pending
                },
                toggle
              ],
              [
                {
                  icon: <ArrowUpRight />,
                  label: t('bots.automations.openOnPage', 'Open on Automations page'),
                  onSelect: () => openBotAutomation(bot.hostId, automation.id, null)
                }
              ],
              deleteItem ? [deleteItem] : []
            ]}
          />
        </>
      }
    />
  )
}

/** A wait still waiting, or one whose delivery failed and stayed so the owner can run it again. */
function WaitRow({
  bot,
  card,
  folded
}: {
  bot: Bot
  card: Extract<BotAutomationCardRow, { kind: 'wait' }>
  folded: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { row } = card
  const { automation } = row
  const [cancelling, setCancelling] = useState(false)
  const [starting, setStarting] = useState(false)
  const paused = pausedState(t, automation.enabled, automationPausedBot(automation, [bot]))
  const rowState: BotRowState | null =
    paused && !card.running
      ? paused
      : card.failed
        ? { kind: 'failed', label: t('bots.automations.failed', 'Failed') }
        : card.running
          ? { kind: 'running', label: t('bots.automations.running', 'Running') }
          : null
  const trouble = isBotRowTrouble(rowState)
  if (folded && !trouble) {
    return null
  }
  const cancel = (): void => {
    setCancelling(true)
    void deleteAutomationForTarget(automation, botTarget(bot))
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setCancelling(false))
  }
  const runNow = (): void => {
    setStarting(true)
    void runAutomationNowForTarget(automation, botTarget(bot))
      .then(() =>
        toast.message(
          t('auto.components.automations.AutomationsPage.a1bdb57008', 'Automation run queued.')
        )
      )
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setStarting(false))
  }
  const canInspectOrRerun = card.failed || card.running
  const open = canInspectOrRerun
    ? () =>
        openBotAutomation(bot.hostId, automation.id, card.failed ? (row.latestRunId ?? null) : null)
    : undefined
  return (
    <BotPanelRow
      rowKey={`wait:${row.key}`}
      icon={<BotRowStateIcon state={rowState} kind={<Hourglass className={ICON} />} />}
      title={automation.name}
      state={rowState?.label}
      dimmed={rowState?.kind === 'paused'}
      card={
        automation.once
          ? { state: rowState, facts: [{ text: waitRowDetail(automation.once) }] }
          : null
      }
      onOpen={open}
      actionsShown={cancelling || starting}
      actions={
        <>
          {card.failed && (
            <Button
              variant="ghost"
              size="xs"
              className="h-6"
              disabled={starting || cancelling}
              onClick={runNow}
            >
              {t('bots.automations.runNow', 'Run now')}
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            className="h-6"
            disabled={cancelling || starting}
            onClick={cancel}
            aria-label={t('bots.waits.cancelNamed', 'Cancel waiting for {{name}}', {
              name: stripLeadingWaitPrefix(automation.name)
            })}
          >
            {t('bots.waits.cancel', 'Cancel')}
          </Button>
        </>
      }
    />
  )
}

export function UpcomingItem({
  membership,
  row,
  upNext,
  now,
  folded,
  deletion
}: {
  membership: BotAutomationMembership
  row: BotAutomationCardRow
  upNext: UpNextState | undefined
  now: number
  /** The section is folded: only rows in trouble render. */
  folded: boolean
  /** Delete for an automation row; none elsewhere. */
  deletion?: BotAutomationRowDeletion | null
}): React.JSX.Element | null {
  const { bot } = membership
  switch (row.kind) {
    case 'look-around':
      return <LookAroundRow bot={bot} row={row} state={upNext} now={now} folded={folded} />
    case 'tidy-up':
      // Its next run is a window, or whenever this computer wakes after one, so it says no time.
      return <TidyUpRow bot={bot} folded={folded} />
    case 'automation':
      return (
        <AutomationRow
          card={row}
          membership={membership}
          now={now}
          folded={folded}
          deletion={deletion ?? null}
        />
      )
    case 'wait':
      return <WaitRow bot={bot} card={row} folded={folded} />
  }
}
