import { replaceEqualDeep } from '@tanstack/react-query'
import { memo, useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react'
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
import { readHostBotById, subscribeHostBots, useListedHostBots } from '../core/host-bot-store'
import type { useTaskBotHosts } from './use-task-bot-hosts'
import type { TaskBotHost } from './task-bot-hosts'
import { createKeyedUpdateListeners } from '../../host-screen/identity/updates/keyed-update-listeners'
type Picker = ReturnType<typeof useTaskBotHosts>
type Heading = Picker['heading']
function createSelection(heading: Heading, clear: () => void) {
  const listeners = createKeyedUpdateListeners()
  let picked = heading.getSoleReady()
  let cached: { bot: PhoneBot | null; ready: boolean } | undefined
  // A manual pick (null) stays in charge if React reconnects the layout effect.
  let stopAuto: (() => void) | undefined | null
  function select(next: typeof picked) {
    const keys = new Set([picked?.hostKey, next?.hostKey])
    picked = next
    listeners.notify([...keys].filter((k) => k !== undefined))
  }
  const sync = () => select(heading.getSoleReady())
  return {
    ...listeners,
    read: () => picked,
    ready: (bot: PhoneBot | null) =>
      cached?.bot === bot ? cached.ready : (cached = { bot, ready: !!bot && !bot.paused }).ready,
    forHost: (key: string) => (picked?.hostKey === key ? picked.botId : null),
    follow: () => {
      if (stopAuto !== null) {
        stopAuto = heading.subscribe(sync)
        sync()
      }
      return () => stopAuto?.()
    },
    pick(hostKey: string, botId: string) {
      stopAuto?.()
      stopAuto = null
      clear()
      select({ hostKey, botId })
    }
  }
}
type Selection = ReturnType<typeof createSelection>
type SheetProps = {
  target: SendTaskTarget
  picker: Picker
  busy: boolean
  setBusy: (busy: boolean) => void
  onSent: (host: TaskBotHost, bot: PhoneBot, sessionId: string) => void
  onClose: () => void
}
export function SendTaskToBotSheet(props: SheetProps) {
  const { target, picker, busy, onClose } = props
  const { hostSlots, heading } = picker
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [note, setNote] = useState('')
  const [failure, fail] = useState<string | null>(null)
  const [selection] = useState(() => createSelection(heading, () => fail(null)))
  useLayoutEffect(selection.follow, [selection])
  const slotProps = { heading, selection, disabled: busy }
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
          <HostSlot key={slot.hostKey} host={slot} {...slotProps} />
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
        <SendTaskSubmit {...props} note={note} selection={selection} fail={fail} />
      </View>
    </View>
  )
}
type Submit = { note: string; selection: Selection; fail(s: string | null): void }
function SendTaskSubmit(props: SheetProps & Submit) {
  const { target, picker, busy, setBusy, onSent, note, selection, fail } = props
  const t = useMobileTranslation()
  const label = t('bots.sendTask.send', 'Send')
  const [sendTask] = useState(createTaskSend)
  const pick = useSyncExternalStore(selection.subscribe, selection.read, () => null)
  const host = pick && picker.hostByKey.get(pick.hostKey)
  const key = host?.online ? host.hostKey : null
  const currentBot = () => (key && pick ? readHostBotById(key, pick.botId) : null)
  const pickedReady = useSyncExternalStore(
    useCallback((l: () => void) => (key ? subscribeHostBots(l, key) : () => {}), [key]),
    () => selection.ready(currentBot()),
    () => false
  )
  const send = async () => {
    const bot = currentBot()
    if (!host || !bot || bot.paused) {
      return
    }
    setBusy(true)
    fail(null)
    const outcome = await sendTask(host, bot, target.task, note)
    if (outcome) {
      setBusy(false)
      return outcome.ok ? onSent(host, outcome.bot, outcome.sessionId) : fail(outcome.failure)
    }
  }
  return <SheetPrimaryButton label={label} busy={busy} disabled={!pickedReady} onPress={send} />
}
function PickedTask({ target: { task, title } }: { target: SendTaskTarget }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reference = workspaceAttachmentReferenceLabel(botTaskAttachment(task), {
    issue: (n) => t('components.smartWorkspaceSourceRow.issue', 'Issue #{{number}}', { number: n }),
    pr: (n) => t('components.smartWorkspaceSourceRow.pullRequest', 'PR #{{number}}', { number: n }),
    mr: (n) => t('components.smartWorkspaceSourceRow.mergeRequest', 'MR !{{number}}', { number: n })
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
type SlotProps = { host: TaskBotHost; selection: Selection; disabled: boolean }
const HostSlot = memo(function HostSlot(props: SlotProps & { heading: Heading }) {
  const { heading, host, selection } = props
  const key = host.hostKey
  const pickedId = useSlot(selection, key, () => selection.forHost(key))
  const bots = useListedHostBots(key)
  const first = useSlot(heading, key, () => heading.firstFor(key))
  const section = { first, pickedId, ...props }
  return bots?.length ? <HostSectionBody {...section} bots={bots} /> : null
})
function useSlot<T>(source: Selection | Heading, key: string, read: () => T) {
  const sub = useCallback((l: () => void) => source.subscribeKey(key, l), [source, key])
  return useSyncExternalStore(sub, read, () => null)
}
type SectionProps = SlotProps & {
  pickedId: string | null
  first: boolean | null
  bots: readonly PhoneBot[]
}
const HostSectionBody = memo(
  function HostSectionBody(props: SectionProps) {
    const t = useMobileTranslation()
    const { host, pickedId, disabled, selection } = props
    const paused = t('bots.row.paused', 'Paused')
    const offline = t('bots.list.offline', 'Offline')
    const purposes = useBotPurposes(host.client, host.pairedHostId, host.hostId, host.online)
    return (
      <>
        {props.first !== null ? <SectionHeader title={host.label} first={props.first} /> : null}
        <ListGroup>
          {sortBotsBySidebarOrder<PhoneBot & { sidebarOrder?: number }>(props.bots).map((bot) => {
            const off = bot.paused || !host.online
            const avatar = mobileBotAvatarSource(bot, host.hostKey)
            return (
              <ListRow
                key={bot.id}
                title={bot.name}
                subtitle={purposes.get(bot.id)}
                subtitleLines={1}
                leading={<MobileBotAvatar avatar={avatar} size={28} />}
                value={off ? (bot.paused ? paused : offline) : undefined}
                selected={off ? undefined : bot.id === pickedId}
                accessibilityRole="radio"
                disabled={off || disabled}
                onPress={() => selection.pick(host.hostKey, bot.id)}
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
