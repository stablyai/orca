import { replaceEqualDeep } from '@tanstack/react-query'
import { memo, useCallback, useMemo, useState, useSyncExternalStore } from 'react'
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
import { readListedHostBots, subscribeHostBots, useListedHostBots } from '../core/host-bot-store'
import type { useTaskBotHosts } from './use-task-bot-hosts'
import type { TaskBotHost } from './task-bot-hosts'
function readySnapshot(key: string | null, picked: (bot: PhoneBot) => boolean) {
  let last: { bots: readonly PhoneBot[]; ready: boolean } | undefined
  return () => {
    const bots = key && readListedHostBots(key)
    return bots && bots !== last?.bots
      ? (last = { bots, ready: bots.some(picked) }).ready
      : (last?.ready ?? false)
  }
}
type Picker = ReturnType<typeof useTaskBotHosts>
export function SendTaskToBotSheet(props: {
  target: SendTaskTarget
  picker: Picker
  busy: boolean
  setBusy: (busy: boolean) => void
  onSent: (host: TaskBotHost, bot: PhoneBot, sessionId: string) => void
  onClose: () => void
}) {
  const { target, picker, busy, setBusy, onSent, onClose } = props
  const { hostSlots, heading } = picker
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [sendTask] = useState(createTaskSend)
  const [note, setNote] = useState('')
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const onPick = useCallback((key: string) => (setPickedKey(key), setFailure(null)), [])
  const readKey = () => pickedKey ?? heading.getSoleReady()
  const key = useSyncExternalStore(heading.subscribe, readKey, () => null)
  const id = key?.slice(0, key.lastIndexOf('\n'))
  const host = useMemo(() => (id ? hostSlots.find((h) => h.hostKey === id) : null), [hostSlots, id])
  const botId = key?.slice(key.lastIndexOf('\n') + 1) ?? null
  const picked = useCallback((b: PhoneBot) => b.id === botId && !b.paused, [botId])
  const onlineKey = host?.online ? host.hostKey : null
  const getReady = useMemo(() => readySnapshot(onlineKey, picked), [onlineKey, picked])
  const pickedReady = useSyncExternalStore(
    (l) => (onlineKey ? subscribeHostBots(l, onlineKey) : () => {}),
    getReady,
    () => false
  )
  const send = async () => {
    const bot = host?.online && readListedHostBots(host.hostKey).find(picked)
    if (!host || !bot) {
      return
    }
    setBusy(true)
    setFailure(null)
    // Two taps can land before `busy` renders; the second gets null.
    const outcome = await sendTask(host, bot, target.task, note)
    if (outcome) {
      setBusy(false)
      return outcome.ok ? onSent(host, outcome.bot, outcome.sessionId) : setFailure(outcome.failure)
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
            heading={heading}
            host={slot}
            pickedId={host === slot && pickedReady ? botId : null}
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
          disabled={!pickedReady}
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
  pickedId: string | null
  disabled: boolean
  onPick: (key: string) => void
}
const HostSlot = memo(function HostSlot(props: SlotProps & { heading: Picker['heading'] }) {
  const { heading, host } = props
  const bots = useListedHostBots(host.hostKey)
  const first = useSyncExternalStore(
    useCallback((l: () => void) => heading.subscribeKey(host.hostKey, l), [heading, host.hostKey]),
    () => heading.firstFor(host.hostKey),
    () => null
  )
  return bots?.length ? <HostSectionBody {...props} first={first} bots={bots} /> : null
})
type SectionProps = SlotProps & { first: boolean | null; bots: readonly PhoneBot[] }
const HostSectionBody = memo(
  function HostSectionBody(props: SectionProps) {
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
                onPress={() => onPick(`${host.hostKey}\n${bot.id}`)}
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
