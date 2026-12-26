// A bot worker's row: the Chats tab lists it under its chat, an item's Links and a chat's worker strip list it flat.
import { View } from 'react-native'
import { CircleX } from 'lucide-react-native'
import { AGENT_FAILURE_COLOR, AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { ListRow } from '../../components/list/ListGroup'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { workerActivityBadgeLabel } from '../../../../src/shared/orchestration/workers/worker-activity-badge'
import { formatNativeChatDuration } from '../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'

export type TreeBot = { id: string; name: string }

/** Spoken and searchable state for a worker row. */
export function botWorkerStateWord(state: BotChatTreeWorker['state'], t: Translate): string | null {
  switch (state) {
    case 'running':
      return t('worktree.agentRowDisplay.working', 'Working')
    case 'failed':
      return t('worktree.agentRowDisplay.failed', 'Failed')
    case 'done':
      return t('worktree.agentRowDisplay.done', 'Done')
    case 'unreachable':
      return t('bots.chats.statusUnknown', 'Status unknown')
    case 'needs-you':
      return t('bots.chats.needsYou', 'Needs you')
    case 'asking-bot':
      return null
  }
}

function WorkerIcon({ state }: { state: BotChatTreeWorker['state'] }) {
  switch (state) {
    case 'running':
    case 'asking-bot':
      return <AgentStateDot state="working" decorative />
    case 'unreachable':
      return <AgentStateDot state="unverifiable" decorative />
    case 'needs-you':
      return <AgentStateDot state="permission" decorative />
    case 'done':
      return <AgentStateDot state="done" decorative />
    case 'failed':
      return <CircleX size={13} color={AGENT_FAILURE_COLOR} />
  }
}

/** A worker's row, as a chat lists it and an item's Links list it (`nested: false`). */
export function MobileBotWorkerRow({
  bot,
  worker,
  onOpen,
  onLongPress,
  nested = true,
  compactText = false,
  subtitle,
  stateLabel,
  leading,
  accessory
}: {
  bot: TreeBot
  worker: BotChatTreeWorker
  onOpen: (() => void) | undefined
  onLongPress?: () => void
  nested?: boolean
  /** Matches compact 14pt typography inside an item's Links card without changing chat/dock rows. */
  compactText?: boolean
  /** In place of its note and branch, as a chat's worker strip says what it is doing. */
  subtitle?: string
  /** Spoken state when the caller maps a finer state onto `worker.state` (e.g. "Idle", "Starting"). */
  stateLabel?: string | null
  leading?: React.ReactNode
  /** After the value, e.g. the Workers sheet's Move. */
  accessory?: React.ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const idle = worker.idle || worker.waitsOnBackground
  const counting = worker.state === 'running' && !idle
  const end = useSharedNowSnapshot(1_000, (now) => (counting ? now : worker.settledAt), counting)
  const workerState = idle
    ? workerActivityBadgeLabel('idle', t)
    : botWorkerStateWord(worker.state, t)
  const value =
    worker.state === 'needs-you' || worker.state === 'unreachable' || idle
      ? (workerState ?? undefined)
      : worker.state === 'asking-bot'
        ? t('bots.chats.askingBot', 'Asking {{name}}', { name: bot.name })
        : end === undefined
          ? undefined
          : formatNativeChatDuration(Math.max(0, (end - worker.startedAt) / 1000), t)
  const note =
    worker.note === 'handed-over'
      ? t('bots.chats.handedOver', 'Handed over')
      : worker.note === 'from-closed-chat'
        ? t('bots.chats.fromClosedChat', 'From closed chat')
        : worker.note === 'automation-terminal'
          ? t('bots.chats.automationTerminal', 'Automation run · terminal')
          : null
  const line2 = [note, worker.branch].filter(Boolean).join(' · ')
  const title = worker.title || t('bots.chats.untitledWorker', 'Worker')
  const resolvedSubtitle = subtitle ?? (line2 || undefined)
  const rawStateWord = stateLabel !== undefined ? stateLabel : workerState
  // Avoid repeating the state word when the subtitle or value already displays it verbatim.
  const stateWord =
    rawStateWord && rawStateWord !== resolvedSubtitle && rawStateWord !== value
      ? rawStateWord
      : null
  const accessibilityLabel = [title, resolvedSubtitle, stateWord, value].filter(Boolean).join(', ')
  return (
    <View style={nested ? styles.nested : undefined}>
      <ListRow
        emphasis="content"
        compactText={compactText}
        title={title}
        subtitle={resolvedSubtitle}
        subtitleLines={subtitle === undefined ? undefined : 1}
        leading={
          leading ??
          (idle ? <AgentStateDot state="idle" decorative /> : <WorkerIcon state={worker.state} />)
        }
        value={value}
        accessory={accessory}
        accessible={onOpen === undefined ? true : undefined}
        accessibilityLabel={accessibilityLabel}
        onPress={onOpen}
        onLongPress={onLongPress}
        disabled={!onOpen}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // Indent only, no guide line: a worker sits one step under its chat.
  nested: { paddingLeft: spacing.xl }
}))
