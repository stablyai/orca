import { useState, type ReactNode } from 'react'
import {
  botLookAround,
  LOOK_AROUND_EVERY_CHOICES,
  lookAroundCustomOf,
  LOOK_AROUND_FOCUS_MAX_LENGTH,
  type BotLookAround,
  type BotUpNext,
  type LookAroundEvery
} from '../../../../src/shared/bots/look-around/bot-look-around'
import {
  lookAroundEveryInZone,
  lookAroundEveryLabel,
  lookAroundIntlClock
} from '../../../../src/shared/bots/look-around/bot-look-around-every-label'
import { ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { TextField } from '../../components/composer-input/TextField'
import {
  ChoiceRows,
  DrillRow,
  SwitchRow
} from '../../host-screen/workspace-options/workspace-option-rows'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import type { SheetBot } from '../core/bot-sheet-operations'
import { lookedWhen } from '../automations/bot-up-next-copy'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'

export type LookAroundPage = 'every' | 'focus'

/** Saves only the changed field, so quick edits and the bot's own chat edits never undo each other. */
type SaveLookAround = (change: Partial<BotLookAround>) => void

/** The desktop's Look around page, for a bot whose host runs looks. */
export function MobileLookAroundSection(props: {
  bot: SheetBot
  upNext: BotUpNext | undefined
  disabled: boolean
  save: SaveLookAround
  onOpen: (page: LookAroundPage) => void
  onLookNow: () => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const setting = botLookAround(props.bot)
  const state = props.upNext?.state
  const lastLookedAt = state?.lastLookedAt
  return (
    <SettingsSection
      first
      footer={t('bots.lookAround.footer', 'Read-only. Each look uses your agent plan.')}
    >
      <SwitchRow
        label={t('bots.lookAround.on', 'Suggest next steps')}
        value={setting.on}
        disabled={props.disabled}
        onChange={(on) => props.save({ on })}
      />
      {setting.on
        ? [
            <DrillRow
              key="every"
              label={t('bots.lookAround.every', 'How often')}
              value={lookAroundEveryInZone(setting, t, lookAroundIntlClock(intlLocale))}
              detail
              disabled={props.disabled}
              onPress={() => props.onOpen('every')}
            />,
            <SwitchRow
              key="weekdays"
              label={t('bots.lookAround.weekdaysOnly', 'Weekdays only')}
              value={setting.weekdaysOnly}
              disabled={props.disabled}
              onChange={(weekdaysOnly) => props.save({ weekdaysOnly })}
            />,
            <DrillRow
              key="focus"
              label={t('bots.lookAround.focus', 'Look for')}
              value={setting.focus || t('bots.lookAround.anything', 'Anything waiting on you')}
              detail
              disabled={props.disabled}
              onPress={() => props.onOpen('focus')}
            />,
            <ListRow
              key="last-looked"
              title={t('bots.lookAround.lastLooked', 'Last looked')}
              value={
                lastLookedAt === undefined
                  ? t('bots.lookAround.notYet', 'Not yet')
                  : lookedWhen(lastLookedAt, t, intlLocale)
              }
            />,
            <ListRow
              key="now"
              title={
                state?.running
                  ? t('bots.lookAround.looking', 'Looking…')
                  : t('bots.lookAround.lookNow', 'Look now')
              }
              accent
              disabled={props.disabled || state?.running === true || props.bot.paused}
              onPress={props.onLookNow}
              accessibilityRole="button"
            />
          ]
        : null}
    </SettingsSection>
  )
}

function FocusField(props: {
  focus: string
  onChange: (focus: string) => void
  onDone: () => void
}) {
  const t = useMobileTranslation()
  return (
    <>
      <TextField
        value={props.focus}
        onChangeText={props.onChange}
        maxLength={LOOK_AROUND_FOCUS_MAX_LENGTH}
        placeholder={t(
          'bots.lookAround.focusPlaceholder',
          'PRs waiting on me, questions in #eng, issues due this week'
        )}
        autoFocus
        returnKeyType="done"
        onSubmitEditing={props.onDone}
      />
      <SettingsNote>
        {t(
          'bots.lookAround.focusDetail',
          'Optional. Leave it empty and it looks for anything waiting on you.'
        )}
      </SettingsNote>
    </>
  )
}

/** How often or Look for, drilled into from Look around, like the workspace options' pages. */
export function MobileLookAroundPage(props: {
  page: LookAroundPage
  bot: SheetBot
  save: SaveLookAround
  onBack: () => void
  /** Offline: the choices and Save are off, and the typed text stays. */
  disabled: boolean
  banner: ReactNode
}) {
  const t = useMobileTranslation()
  useBackClaim(() => {
    props.onBack()
    return true
  })
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const setting = botLookAround(props.bot)
  // Compared with the value as the page opened, so an untouched field never undoes a newer edit.
  const [initialFocus] = useState(setting.focus)
  const [focus, setFocus] = useState(initialFocus)
  const saveFocus = () => {
    if (props.disabled) {
      return
    }
    const typed = focus.trim()
    if (typed !== initialFocus) {
      props.save({ focus: typed })
    }
    props.onBack()
  }
  const title =
    props.page === 'every'
      ? t('bots.lookAround.every', 'How often')
      : t('bots.lookAround.focus', 'Look for')
  const everyChoices: { id: LookAroundEvery | 'custom'; label: string }[] =
    LOOK_AROUND_EVERY_CHOICES.map((id) => ({
      id,
      label: lookAroundEveryLabel({ every: id }, t)
    }))
  if (lookAroundCustomOf(setting)) {
    everyChoices.push({
      id: 'custom',
      label: lookAroundEveryInZone(setting, t, lookAroundIntlClock(intlLocale))
    })
  }
  return (
    <>
      <SheetHeader
        title={title}
        onBack={{
          label: t('bots.lookAround.backToLookAround', 'Back to Look around'),
          onPress: props.onBack
        }}
        {...(props.page === 'focus'
          ? {
              trailing: {
                label: t('bots.lookAround.save', 'Save'),
                onPress: saveFocus,
                disabled: props.disabled
              }
            }
          : {})}
      />
      {props.banner}
      {props.page === 'every' ? (
        <ChoiceRows
          // Custom hours are set on the desktop or by the bot; the phone lists them to show what is picked.
          choices={everyChoices}
          selected={lookAroundCustomOf(setting) ? 'custom' : setting.every}
          disabled={props.disabled}
          onSelect={(every) => {
            if (every !== 'custom') {
              props.save({ every })
            }
            props.onBack()
          }}
        />
      ) : (
        <FocusField focus={focus} onChange={setFocus} onDone={saveFocus} />
      )}
    </>
  )
}
