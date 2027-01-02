import { useRef, useState } from 'react'
import { Text, View, type HostInstance } from 'react-native'
import {
  Clock,
  History,
  Hourglass,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  Trash2,
  Zap
} from 'lucide-react-native'
import { automationPausedBot } from '#shared/automations/automation-paused-bot'
import { stripLeadingWaitPrefix } from '#shared/automations/automation-wait-label'
import { hasAutomationSchedule } from '#shared/automation-event-triggers'
import { useNow } from '../../hooks/use-now'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileDateTimeLocale } from '../../i18n/use-mobile-date-time-locale'
import { botWaitTimeFormat } from '#shared/bots/sidebar/bot-row-line'
import { MobileStateButton, MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotAutomationRow } from '#shared/bots/automations/bot-automation-rows'
import type { BotAutomationView } from '#shared/bots/work/bot-activity-schema'
import type { SheetBot } from '../core/bot-sheet-operations'
import { automationBotPausedLabel } from '../../automations/automation-next-run-label'
import { automationWhenText, automationWontFireNote } from '../core/mobile-bot-sheet-copy'
import { useBotAutomations } from './use-bot-automations'
import { optionStylesSheet } from '../settings/mobile-bot-option-styles'
import type { Translate } from '../../i18n/mobile-i18n'
import type { PresentAutomationSheet } from '../../automations/AutomationSheets'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../theme/themed-styles'

/** What an automation's ⋯ menu can do besides Run now and Delete; each is absent where it can't. */
type BotAutomationRowActions = {
  onEdit: ((automationId: string) => void) | null
  /** Drafts a message in the agent's chat, where its events are changed. */
  onAskInChat: ((draft: string) => void) | null
  onViewRuns: ((automationId: string) => void) | null
  /** Opens a confirm beside the drawer; null where none can open, which leaves out Delete. */
  present: PresentAutomationSheet | null
}

/** An automation's or wait's line, naming the paused bot stopping it. */
function whenLine(when: string, automation: BotAutomationView, bot: SheetBot, t: Translate) {
  const pausedBot = automationPausedBot(automation, [bot])
  return pausedBot ? `${when} · ${automationBotPausedLabel(pausedBot.name, t)}` : when
}

function AutomationRow(props: {
  row: BotAutomationRow<BotAutomationView>
  bot: SheetBot
  disabled: boolean
  actions: BotAutomationRowActions
  onSetEnabled: (next: boolean) => void
  onRunNow: () => void
  onDelete: (() => void) | null
  dateTimeLocale: string
}) {
  const colors = useMobileColors()
  const optionStyles = useThemedStyles(optionStylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const anchor = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const { automation, failing } = props.row
  const { onEdit, onAskInChat, onViewRuns } = props.actions
  const wontFire = automationWontFireNote(automation, props.bot, t, intlLocale)
  const Kind = hasAutomationSchedule(automation) ? Clock : Zap
  const menu: ActionSheetAction[][] = [
    [
      {
        label: t('bots.automations.runNow', 'Run now'),
        icon: Play,
        disabled: props.disabled,
        onPress: props.onRunNow
      },
      ...(onEdit
        ? [
            {
              label: t('common.edit', 'Edit'),
              icon: Pencil,
              closeBeforePress: true,
              onPress: () => onEdit(automation.id)
            }
          ]
        : []),
      ...(onAskInChat
        ? [
            {
              label: t('automations.botEvents.editInChat', 'Edit in chat'),
              icon: MessageSquare,
              closeBeforePress: true,
              onPress: () =>
                onAskInChat(
                  t('automations.botEvents.editDraft', 'Change the automation “{{name}}”: ', {
                    name: automation.name
                  })
                )
            }
          ]
        : []),
      ...(onViewRuns
        ? [
            {
              label: t('bots.automations.viewRuns', 'View runs'),
              icon: History,
              closeBeforePress: true,
              onPress: () => onViewRuns(automation.id)
            }
          ]
        : [])
    ],
    props.onDelete
      ? [
          {
            label: t('automations.mobile.deleteAutomation', 'Delete automation'),
            icon: Trash2,
            destructive: true,
            disabled: props.disabled,
            closeBeforePress: true,
            onPress: props.onDelete
          }
        ]
      : []
  ]
  return (
    <View ref={anchor} collapsable={false}>
      <ListRow
        emphasis="content"
        title={automation.name}
        subtitle={whenLine(
          automationWhenText(automation, automation.enabled, t, props.dateTimeLocale),
          automation,
          props.bot,
          t
        )}
        subtitleNote={
          props.row.needsSignIn
            ? { text: t('bots.upcoming.needsSignIn', 'Needs sign-in'), color: colors.agentQuestion }
            : failing
              ? {
                  text: t('bots.automations.couldNotFinish', 'Couldn’t finish'),
                  color: colors.statusRed
                }
              : undefined
        }
        leading={<Kind {...KIND_GLYPH} color={colors.textSecondary} />}
        onPress={() => setMenuOpen(true)}
        detail={wontFire ? <Text style={optionStyles.optionRowDetail}>{wontFire}</Text> : undefined}
        accessory={
          <MobileSwitch
            value={automation.enabled}
            onValueChange={props.onSetEnabled}
            disabled={props.disabled}
            accessibilityLabel={
              automation.enabled
                ? t('bots.automations.pause', 'Pause {{name}}', { name: automation.name })
                : t('bots.automations.resume', 'Resume {{name}}', { name: automation.name })
            }
          />
        }
      />
      <PullDownMenu
        visible={menuOpen}
        anchorRef={anchor}
        groups={menu}
        onClose={() => setMenuOpen(false)}
      />
    </View>
  )
}

/** A wait the bot set itself; Cancel deletes it without running it, and doesn't ask first (as on the
 *  desktop). */
function WaitRow(props: {
  row: BotAutomationRow<BotAutomationView>
  bot: SheetBot
  now: number
  disabled: boolean
  onCancel: () => void
  dateTimeLocale: string
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { automation } = props.row
  const by = automation.once?.by
  return (
    <ListRow
      emphasis="content"
      title={automation.name}
      leading={<Hourglass {...KIND_GLYPH} color={colors.textSecondary} />}
      subtitle={whenLine(
        by === undefined
          ? t('bots.waits.noDeadline', 'No deadline')
          : t('bots.waits.until', 'Until {{time}}', {
              time: new Intl.DateTimeFormat(
                props.dateTimeLocale,
                botWaitTimeFormat(by, props.now, props.dateTimeLocale)
              ).format(by)
            }),
        automation,
        props.bot,
        t
      )}
      accessory={
        <MobileStateButton
          inRow
          label={t('bots.waits.cancel', 'Cancel')}
          accessibilityLabel={t('bots.waits.cancelNamed', 'Cancel waiting for {{name}}', {
            name: stripLeadingWaitPrefix(automation.name)
          })}
          onPress={props.onCancel}
          disabled={props.disabled}
        />
      }
    />
  )
}

const KIND_GLYPH = { size: 18, strokeWidth: 1.8 } as const

/** The desktop's Automations panel: each automation in the bot's home with its switch, a tap opening
 *  its menu (Run now, Edit, Edit in chat, View runs, Delete), then its waits, with Cancel, then New
 *  automation; nothing while there's none and none can be made. */
export function MobileBotAutomationsTab(props: {
  client: RpcClient | null
  bot: SheetBot
  rows: readonly BotAutomationRow<BotAutomationView>[] | null
  /** One-shot "wait for X, then do Y" automations the bot made. */
  waits?: readonly BotAutomationRow<BotAutomationView>[]
  showToast: (message: string, durationMs?: number) => void
  onNewAutomation: (() => void) | null
  actions: BotAutomationRowActions
  /** The host answers: off, the switches and Run now are too. */
  online: boolean
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const dateTimeLocale = useMobileDateTimeLocale()
  const { present } = props.actions
  const now = useNow(60_000)
  const { rows, waits, saving, setAutomationEnabled, runNow, remove } = useBotAutomations({
    client: props.client,
    rows: props.rows,
    waits: props.waits ?? NO_WAITS,
    showToast: props.showToast
  })
  if (!rows) {
    return <MobileStateView loading title={t('bots.activity.loading', 'Loading activity…')} />
  }
  if (rows.length + waits.length === 0 && !props.onNewAutomation) {
    return null
  }
  return (
    <>
      <SectionHeader title={t('bots.sheet.automations', 'Automations')} />
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        {[
          ...rows.map((row) => (
            <AutomationRow
              key={row.key}
              row={row}
              bot={props.bot}
              disabled={!props.online || saving.has(row.automation.id)}
              actions={props.actions}
              onSetEnabled={(next) => void setAutomationEnabled(row.automation.id, next)}
              onRunNow={() => void runNow(row.automation.id)}
              onDelete={
                present
                  ? () =>
                      present({
                        kind: 'confirm',
                        title: t('common.delete', 'Delete'),
                        message: t(
                          'automations.mobile.deleteRetained',
                          'Delete “{{name}}” and its retained runs?',
                          { name: row.automation.name }
                        ),
                        confirmLabel: t('common.delete', 'Delete'),
                        destructive: true,
                        onConfirm: () => void remove(row.automation.id)
                      })
                  : null
              }
              dateTimeLocale={dateTimeLocale}
            />
          )),
          ...waits.map((row) => (
            <WaitRow
              key={`wait:${row.key}`}
              row={row}
              bot={props.bot}
              now={now}
              disabled={!props.online || saving.has(row.automation.id)}
              onCancel={() => void remove(row.automation.id)}
              dateTimeLocale={dateTimeLocale}
            />
          )),
          ...(props.onNewAutomation
            ? [
                <ListRow
                  key="new"
                  title={t('bots.automations.newAutomation', 'New automation')}
                  leading={<Plus {...KIND_GLYPH} color={colors.textSecondary} />}
                  onPress={props.onNewAutomation}
                />
              ]
            : [])
        ]}
      </ListGroup>
    </>
  )
}

const NO_WAITS: readonly BotAutomationRow<BotAutomationView>[] = []
