import { replaceEqualDeep } from '@tanstack/react-query'
import { memo, useCallback, useMemo, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { botTaskAttachment } from '../../../../src/shared/bots/bot-task-handoff'
import { BOT_TAKE_OVER_GOAL_MAX } from '../../../../src/shared/bots/work/bot-take-over'
import { sortBotsBySidebarOrder } from '../../../../src/shared/bots/workspaces/bot-homes'
import { workspaceAttachmentReferenceLabel } from '../../../../src/shared/workspace-attachments/workspace-attachments'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileBotAvatar } from '../avatars/MobileBotAvatar'
import type { PhoneBot } from '../core/host-bots-operations'
import { useBotPurposes } from '../create/use-bot-purposes'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { SendTaskTarget } from './send-task-target'
import { createTaskSend } from './send-task-to-bot'
import { useListedHostBots } from '../core/host-bot-store'
import type { useTaskBotHosts } from './use-task-bot-hosts'
import type { TaskBotHost } from './task-bot-hosts'
const pickKey = (host: TaskBotHost, bot: PhoneBot) => `${host.hostKey}\n${bot.id}`
function usePickedTaskBot(slots: readonly TaskBotHost[], key?: string | null) {
  const id = key?.slice(0, key.lastIndexOf('\n'))
  const host = useMemo(() => id && slots.find((h) => h.hostKey === id), [slots, id])
  const bots = useListedHostBots(host && host.online ? host.hostKey : null)
  const bot = useMemo(
    () => host && bots?.find((b) => !b.paused && pickKey(host, b) === key),
    [bots, host, key]
  )
  return { host, bot }
}

export function SendTaskToBotSheet(props: {
  target: SendTaskTarget
  picker: ReturnType<typeof useTaskBotHosts>
  busy: boolean
  setBusy: (busy: boolean) => void
  onSent: (host: TaskBotHost, bot: PhoneBot, sessionId: string) => void
  onClose: () => void
}) {
  const { target, picker, busy, setBusy, onSent, onClose } = props
  const { hostSlots, pickerSummary: summary } = picker
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [sendTask] = useState(createTaskSend)
  const [note, setNote] = useState('')
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const onPick = useCallback((key: string) => (setPickedKey(key), setFailure(null)), [])
  const { host, bot } = usePickedTaskBot(hostSlots, pickedKey ?? summary?.soleReadyKey)
  const send = async () => {
    if (!host || !bot) {
      return
    }
    setBusy(true)
    setFailure(null)
    // Two taps can land before `busy` renders; the second gets null.
    const outcome = await sendTask(host, bot, target.task, note)
    if (!outcome) {
      return
    }
    setBusy(false)
    if (outcome.ok) {
      onSent(host, outcome.bot, outcome.sessionId)
    } else {
      setFailure(outcome.failure)
    }
  }

  return (
    <View>
      <SheetHeader
        titleAboveActions
        title={t('bots.sendTask.title', 'Send to bot in a new chat')}
        belowTitle={<PickedTask target={target} />}
        leading={{ label: t('common.cancel', 'Cancel'), onPress: onClose, disabled: busy }}
      />
      <ScrollView style={styles.bots} keyboardShouldPersistTaps="handled">
        {hostSlots.map((slot) => (
          <HostSlot
            key={slot.hostKey}
            first={summary?.showHeadings ? slot.hostKey === summary.firstPopulatedKey : null}
            host={slot}
            pickedId={host === slot && bot ? bot.id : null}
            disabled={busy}
            onPick={onPick}
          />
        ))}
      </ScrollView>
      <SectionHeader
        title={`${t('bots.sendTask.note', 'What should it do?')} ${t('bots.handToBot.optional', '(optional)')}`}
      />
      <MessageBox
        value={note}
        onChangeText={setNote}
        maxLength={BOT_TAKE_OVER_GOAL_MAX}
        lines={{ min: 1, max: 7 }}
        autoComplete="off"
        editable={!busy}
      />
      {failure ? (
        <Text style={styles.failure} accessibilityRole="alert">
          {failure}
        </Text>
      ) : null}
      <View style={styles.footer}>
        <SheetPrimaryButton
          label={t('bots.sendTask.send', 'Send')}
          busy={busy}
          disabled={!bot}
          onPress={() => void send()}
        />
      </View>
    </View>
  )
}

function PickedTask({ target: { task, title } }: { target: SendTaskTarget }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reference = workspaceAttachmentReferenceLabel(botTaskAttachment(task), {
    issue: (number) =>
      t('components.smartWorkspaceSourceRow.issue', 'Issue #{{number}}', { number }),
    pr: (number) =>
      t('components.smartWorkspaceSourceRow.pullRequest', 'PR #{{number}}', { number }),
    mr: (number) =>
      t('components.smartWorkspaceSourceRow.mergeRequest', 'MR !{{number}}', { number })
  })
  return (
    <View style={styles.task} accessible accessibilityLabel={`${title}, ${reference}`}>
      <View style={styles.taskLogo}>
        <TaskProviderLogo provider={task.provider} size={18} color={colors.textSecondary} />
      </View>
      <View style={styles.taskText}>
        <Text style={styles.taskTitle} numberOfLines={2} ellipsizeMode="tail">
          {title}
        </Text>
        <Text style={styles.taskReference}>{reference}</Text>
      </View>
    </View>
  )
}

type SlotProps = {
  host: TaskBotHost
  first: boolean | null
  pickedId: string | null
  disabled: boolean
  onPick: (key: string) => void
}
const HostSlot = memo(function HostSlot(props: SlotProps) {
  const bots = useListedHostBots(props.host.hostKey)
  return bots?.length ? <HostSectionBody {...props} bots={bots} /> : null
})
const HostSectionBody = memo(
  function HostSectionBody(props: SlotProps & { bots: readonly PhoneBot[] }) {
    const t = useMobileTranslation()
    const { host, pickedId, disabled, onPick } = props
    const purposes = useBotPurposes(host.client, host.pairedHostId, host.hostId, host.online)
    return (
      <>
        {props.first !== null ? <SectionHeader title={host.label} first={props.first} /> : null}
        <ListGroup>
          {sortBotsBySidebarOrder<PhoneBot & { sidebarOrder?: number }>(props.bots).map((bot) => {
            const off = bot.paused || !host.online
            return (
              <ListRow
                key={bot.id}
                title={bot.name}
                subtitle={purposes.get(bot.id)}
                subtitleLines={1}
                leading={
                  <MobileBotAvatar avatar={mobileBotAvatarSource(bot, host.hostKey)} size={28} />
                }
                value={
                  !off
                    ? undefined
                    : bot.paused
                      ? t('bots.row.paused', 'Paused')
                      : t('bots.list.offline', 'Offline')
                }
                selected={off ? undefined : bot.id === pickedId}
                accessibilityRole="radio"
                disabled={off || disabled}
                onPress={() => onPick(pickKey(host, bot))}
              />
            )
          })}
        </ListGroup>
      </>
    )
  },
  (a, b) => a.host === b.host && replaceEqualDeep(a, b) === a
)

const stylesSheet = themedStyleSheet((colors) => ({
  bots: { maxHeight: 300 },
  task: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'flex-start',
    gap: 10,
    marginTop: spacing.sm,
    marginHorizontal: spacing.md
  },
  taskLogo: { marginTop: 2 },
  taskText: { flexShrink: 1, minWidth: 0 },
  taskTitle: { ...type.rowTitle, fontWeight: '400', color: colors.textPrimary },
  taskReference: { ...type.rowSubtitle, color: colors.textMuted },
  failure: {
    color: colors.statusRed,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.md
  },
  footer: { marginTop: spacing.xl }
}))
