import { replaceEqualDeep } from '@tanstack/react-query'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { ScrollView, type ScrollViewInstance, Text, View } from 'react-native'
import { botTaskAttachment } from '#shared/bots/bot-task-handoff'
import { BOT_TAKE_OVER_GOAL_MAX } from '#shared/bots/work/bot-take-over'
import { sortBotsBySidebarOrder } from '#shared/bots/workspaces/bot-homes'
import { workspaceAttachmentReferenceLabel } from '#shared/workspace-attachments/workspace-attachments'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetTopFade } from '../../components/bottom-drawer/sheet-top-fade'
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
const rowKey = (host: string, id: string) => `${host}\0${id}`
function createSelection(heading: Heading, clear: () => void) {
  const listeners = createKeyedUpdateListeners()
  let picked = heading.getSoleReady()
  // A manual pick (null) stays in charge if React reconnects the layout effect.
  let stopAuto: (() => void) | undefined | null
  const selected = () => picked && rowKey(picked.hostKey, picked.botId)
  function select(next: typeof picked) {
    const before = selected()
    picked = next
    listeners.notify([before, selected()].filter((k) => k !== null))
  }
  const sync = () => select(heading.getSoleReady())
  return {
    ...listeners,
    read: () => picked,
    selected,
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
type SheetProps = Pick<Picker, 'heading' | 'hostKeys'> & {
  target: SendTaskTarget
  busy: boolean
  setBusy: (busy: boolean) => void
  setHasNote: (hasNote: boolean) => void
  onSent: (host: TaskBotHost, bot: PhoneBot, sessionId: string) => void
  onClose: () => void
}
export const SendTaskToBotSheet = memo(function SendTaskToBotSheet(props: SheetProps) {
  const { target, hostKeys, heading, busy, setHasNote, onClose } = props
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [note, setNote] = useState('')
  const hasNote = note.trim() !== ''
  useEffect(() => {
    setHasNote(hasNote)
    return () => setHasNote(false)
  }, [hasNote, setHasNote])
  const list = useRef<ScrollViewInstance>(null)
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
        leading={{
          label: t('common.cancel', 'Cancel'),
          symbol: 'close',
          onPress: onClose,
          disabled: busy
        }}
      />
      <SheetTopFade list={list} />
      <ScrollView ref={list} style={styles.bots} keyboardShouldPersistTaps="handled">
        {hostKeys.map((key) => (
          <HostSlot key={key} hostKey={key} {...slotProps} />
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
})
type Submit = { note: string; selection: Selection; fail(s: string | null): void }
function SendTaskSubmit(props: SheetProps & Submit) {
  const { target, heading, busy, setBusy, onSent, note, selection, fail } = props
  const t = useMobileTranslation()
  const label = t('bots.sendTask.send', 'Send')
  const [sendTask] = useState(createTaskSend)
  const pick = useSyncExternalStore(selection.subscribe, selection.read, () => null)
  const host = useHost(heading, pick?.hostKey ?? '')
  const key = host?.online ? host.hostKey : null
  const currentBot = () => (key && pick ? readHostBotById(key, pick.botId) : null)
  const ready = useSyncExternalStore(
    useCallback((l: () => void) => (key ? subscribeHostBots(l, key) : () => {}), [key]),
    () => currentBot()?.paused === false,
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
  return <SheetPrimaryButton label={label} busy={busy} disabled={!ready} onPress={send} />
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
type SlotProps = { heading: Heading; selection: Selection; disabled: boolean }
const HostSlot = memo(function HostSlot(props: SlotProps & { hostKey: string }) {
  const { heading, hostKey: key } = props
  const host = useHost(heading, key)
  const bots = useListedHostBots(key)
  const first = useSlot(heading, key, () => heading.firstFor(key))
  const section = { ...props, first }
  return host && bots?.length ? <HostSectionBody {...section} host={host} bots={bots} /> : null
})
const useHost = ({ hostMeta }: Heading, key: string) =>
  useSlot(hostMeta, key, () => hostMeta.get(key))
type Listeners = ReturnType<typeof createKeyedUpdateListeners>
function useSlot<T>(source: Listeners, key: string, read: () => T) {
  const sub = useCallback((l: () => void) => source.subscribeKey(key, l), [source, key])
  return useSyncExternalStore(sub, read, () => null)
}
type Section = SlotProps & { host: TaskBotHost; first: boolean | null; bots: readonly PhoneBot[] }
type Row = { selection: Selection; id: string; children(picked: boolean): React.ReactElement }
function BotRow({ selection, id, children }: Row) {
  return children(!!useSlot(selection, id, () => selection.selected() === id))
}
const HostSectionBody = memo(
  function HostSectionBody(props: Section) {
    const t = useMobileTranslation()
    const { host, selection, disabled } = props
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
              <BotRow key={bot.id} selection={selection} id={rowKey(host.hostKey, bot.id)}>
                {(picked) => (
                  <ListRow
                    title={bot.name}
                    subtitle={purposes.get(bot.id)}
                    subtitleLines={1}
                    leading={<MobileBotAvatar avatar={avatar} size={28} />}
                    value={off ? (bot.paused ? paused : offline) : undefined}
                    selected={off ? undefined : picked}
                    accessibilityRole="radio"
                    disabled={off || disabled}
                    onPress={() => selection.pick(host.hostKey, bot.id)}
                  />
                )}
              </BotRow>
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
