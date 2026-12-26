// Pick a bot for a task and, optionally, say what it should do, as the desktop's Send to bot… does.
import { memo, useCallback, useState } from 'react'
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
import type { TaskBotHost } from './task-bot-hosts'

const pickKey = (host: TaskBotHost, bot: PhoneBot) => `${host.hostKey}\n${bot.id}`

export function SendTaskToBotSheet({
  target,
  hosts,
  pairedHostId,
  busy,
  setBusy,
  onSent,
  onClose
}: {
  target: SendTaskTarget
  hosts: readonly TaskBotHost[]
  pairedHostId: string
  /** A send is out; its drawer stays open meanwhile. */
  busy: boolean
  setBusy: (busy: boolean) => void
  onSent: (host: TaskBotHost, bot: PhoneBot, sessionId: string) => void
  onClose: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [sendTask] = useState(createTaskSend)
  const [note, setNote] = useState('')
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const onPick = useCallback((key: string) => (setPickedKey(key), setFailure(null)), [])
  const ready = hosts.flatMap((host) =>
    host.online ? host.bots.filter((bot) => !bot.paused).map((bot) => ({ host, bot })) : []
  )
  // With one bot to send to there is nothing to pick.
  const picked =
    pickedKey === null
      ? ready.length === 1
        ? ready[0]
        : undefined
      : ready.find(({ host, bot }) => pickKey(host, bot) === pickedKey)

  const send = async () => {
    if (!picked) {
      return
    }
    setBusy(true)
    setFailure(null)
    // Two taps can land before `busy` renders; the second gets null.
    const outcome = await sendTask(picked.host, picked.bot, target.task, note)
    if (!outcome) {
      return
    }
    setBusy(false)
    if (outcome.ok) {
      onSent(picked.host, outcome.bot, outcome.sessionId)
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
        {hosts.map((host, index) => (
          <HostSection
            key={host.hostKey}
            first={hosts.length > 1 ? index === 0 : null}
            host={host}
            pairedHostId={pairedHostId}
            pickedId={picked?.host === host ? picked.bot.id : null}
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
          disabled={!picked}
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

const HostSection = memo(function HostSection(props: {
  host: TaskBotHost
  first: boolean | null
  pairedHostId: string
  pickedId: string | null
  disabled: boolean
  onPick: (key: string) => void
}) {
  const t = useMobileTranslation()
  const { host, pairedHostId, pickedId, disabled, onPick } = props
  const purposes = useBotPurposes(host.client, pairedHostId, host.hostId, host.online)
  return (
    <>
      {props.first !== null ? <SectionHeader title={host.label} first={props.first} /> : null}
      <ListGroup>
        {sortBotsBySidebarOrder<PhoneBot & { sidebarOrder?: number }>(host.bots).map((bot) => {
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
})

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
