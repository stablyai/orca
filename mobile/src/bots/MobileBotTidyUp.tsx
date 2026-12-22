// The desktop's Memory upkeep on the phone: Tidy-up's switch, How often, Tidy now, and the last
// run's changes with Undo, which reverts the whole run (its one History row).
import type { ReactNode } from 'react'
import {
  botTidyUp,
  formatTidyUpTime,
  TIDY_UP_EVERY_CHOICES,
  tidyUpTimeChoices,
  type BotTidyUp,
  type BotTidyUpView,
  type TidyUpEvery
} from '../../../src/shared/bots/bot-tidy-up'
import { useAutomationSheet } from '../automations/AutomationSheets'
import { PickerRow } from '../automations/BotAutomationWhenRows'
import { ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { DrillRow, SwitchRow } from '../host-screen/workspace-options/workspace-option-rows'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { lookedWhen } from './bot-up-next-copy'
import type { SheetBot } from './bot-sheet-operations'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'

export type TidyUpPage = 'schedule' | 'summary'
type Run = NonNullable<BotTidyUpView['last']>

function everyLabel(t: ReturnType<typeof useMobileTranslation>, every: TidyUpEvery): string {
  return every === 'night'
    ? t('bots.tidyUp.everyDay', 'Every day')
    : t('bots.tidyUp.everySevenDays', 'Every 7 days')
}

function formatTime(at: string, intlLocale: string): string {
  return formatTidyUpTime(at, (date, options) =>
    new Intl.DateTimeFormat(intlLocale, options).format(date)
  )
}

function scheduleSummary(
  t: ReturnType<typeof useMobileTranslation>,
  setting: BotTidyUp,
  intlLocale: string
): string {
  const time = formatTime(setting.at, intlLocale)
  return setting.every === 'night'
    ? t('bots.tidyUp.everyDayAfter', 'Every day after {{time}}', { time })
    : t('bots.tidyUp.everySevenDaysAfter', 'Every 7 days after {{time}}', { time })
}

export function MobileTidyUpSection(props: {
  bot: SheetBot
  view: BotTidyUpView | null
  disabled: boolean
  save: (change: Partial<BotTidyUp>) => void
  onOpen: (page: TidyUpPage) => void
  onTidyNow: () => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const setting = botTidyUp(props.bot)
  const last = props.view?.last ?? null
  return (
    <SettingsSection
      first
      footer={
        setting.on && !setting.timezone
          ? t('bots.tidyUp.usesComputerClock', 'Uses the computer’s clock.')
          : undefined
      }
    >
      <SwitchRow
        label={t('bots.tidyUp.onLabel', 'Tidy memory')}
        detail={
          props.view?.turnedOff
            ? t('bots.tidyUp.turnedOff', 'Turned off after 10 tidy-ups in a row failed.')
            : undefined
        }
        value={setting.on}
        disabled={props.disabled}
        onChange={(on) => props.save({ on })}
      />
      {setting.on
        ? [
            <DrillRow
              key="schedule"
              label={t('bots.tidyUp.schedule', 'Schedule')}
              value={scheduleSummary(t, setting, intlLocale)}
              disabled={props.disabled}
              onPress={() => props.onOpen('schedule')}
            />,
            <ListRow
              key="last"
              title={t('bots.tidyUp.lastTidied', 'Last tidied')}
              value={last ? lookedWhen(last.at, t, intlLocale) : t('bots.tidyUp.never', 'Not yet')}
              navigates={last !== null}
              onPress={last ? () => props.onOpen('summary') : undefined}
            />,
            <ListRow
              key="now"
              title={
                props.view?.running
                  ? t('bots.tidyUp.tidying', 'Tidying…')
                  : t('bots.tidyUp.now', 'Tidy now')
              }
              accent
              disabled={props.disabled || props.view?.running === true || props.bot.paused}
              onPress={props.onTidyNow}
              accessibilityRole="button"
            />
          ]
        : null}
    </SettingsSection>
  )
}

function SummaryGroup(props: { title: string; lines: string[] }) {
  if (props.lines.length === 0) {
    return null
  }
  return (
    <SettingsSection title={props.title}>
      {props.lines.map((line) => (
        <ListRow key={line} title={line} wrapTitle />
      ))}
    </SettingsSection>
  )
}

function Summary(props: { run: Run; busy: boolean; onUndo: (rowId: string) => void }) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { run } = props
  const minutes = Math.max(1, Math.round(run.tookMs / 60_000))
  const tidied = [
    ...(run.merged > 0
      ? [
          t('bots.tidyUp.merged', 'Merged {{count}} repeated lines', {
            count: run.merged,
            defaultValue_one: 'Merged {{count}} repeated line'
          })
        ]
      : []),
    ...run.replaced.map((fact) => t('bots.tidyUp.replaced', 'Marked replaced: {{fact}}', { fact })),
    ...run.filed.map(({ topic, count }) =>
      t('bots.tidyUp.filed', 'Filed {{count}} lines into memory/{{topic}}.md', {
        count,
        topic,
        defaultValue_one: 'Filed {{count}} line into memory/{{topic}}.md'
      })
    ),
    ...(run.moved > 0
      ? [
          t('bots.tidyUp.moved', 'Moved {{count}} old lines to the archive', {
            count: run.moved,
            defaultValue_one: 'Moved {{count}} old line to the archive'
          })
        ]
      : [])
  ]
  return (
    <>
      <SettingsNote>
        {[
          lookedWhen(run.at, t, intlLocale),
          t('bots.tidyUp.readChats', 'read {{count}} chats', {
            count: run.chats,
            defaultValue_one: 'read {{count}} chat'
          }),
          t('bots.tidyUp.took', 'took {{value}} min', { value: minutes })
        ].join(' · ')}
      </SettingsNote>
      <SummaryGroup title={t('bots.tidyUp.learned', 'Learned from chats')} lines={run.learned} />
      <SummaryGroup title={t('bots.tidyUp.tidied', 'Tidied')} lines={tidied} />
      <SettingsSection
        footer={t(
          'bots.tidyUp.undoNoteShort',
          'Puts MEMORY.md back as it was before this tidy-up.'
        )}
      >
        <ListRow
          title={
            run.undone
              ? t('bots.tidyUp.undone', 'Undone')
              : t('bots.tidyUp.undoAll', 'Undo this tidy-up')
          }
          accent={!run.undone}
          disabled={!run.undone && (run.rowId === null || props.busy)}
          onPress={run.undone ? undefined : () => run.rowId && props.onUndo(run.rowId)}
          accessibilityRole="button"
        />
      </SettingsSection>
    </>
  )
}

/** Schedule (Repeat and Run after), or the last run's changes, drilled into from Memory upkeep. */
export function MobileTidyUpPage(props: {
  page: TidyUpPage
  bot: SheetBot
  view: BotTidyUpView | null
  busy: boolean
  supportsTime: boolean
  save: (change: Partial<BotTidyUp>) => void
  onUndo: (rowId: string) => void
  onBack: () => void
  /** Offline: Schedule and Undo are off. */
  disabled: boolean
  banner: ReactNode
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const sheet = useAutomationSheet()
  useBackClaim(() => {
    props.onBack()
    return true
  })
  const setting = botTidyUp(props.bot)
  const run = props.view?.last ?? null
  return (
    <>
      <SheetHeader
        title={
          props.page === 'schedule'
            ? t('bots.tidyUp.schedule', 'Schedule')
            : t('bots.tidyUp.summaryTitle', 'Last tidy-up')
        }
        onBack={{
          label: t('bots.tidyUp.backToTidyUp', 'Back to Memory upkeep'),
          onPress: props.onBack
        }}
      />
      {props.banner}
      {props.page === 'schedule' ? (
        <>
          <SettingsSection
            first
            footer={
              setting.timezone
                ? undefined
                : t('bots.tidyUp.usesComputerClock', 'Uses the computer’s clock.')
            }
          >
            <PickerRow
              label={t('bots.tidyUp.repeat', 'Repeat')}
              value={setting.every}
              options={TIDY_UP_EVERY_CHOICES.map((value) => ({
                value,
                label: everyLabel(t, value)
              }))}
              present={sheet.present}
              disabled={props.disabled}
              onSelect={(every) => props.save({ every })}
            />
            <PickerRow
              label={t('bots.tidyUp.runAfter', 'Run after')}
              value={setting.at}
              options={tidyUpTimeChoices(setting.at).map((value) => ({
                value,
                label: formatTime(value, intlLocale)
              }))}
              present={sheet.present}
              disabled={props.disabled || !props.supportsTime}
              onSelect={(at) => props.save({ at })}
            />
          </SettingsSection>
          {sheet.host}
        </>
      ) : run ? (
        <Summary run={run} busy={props.busy || props.disabled} onUndo={props.onUndo} />
      ) : null}
    </>
  )
}
