import { Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { BotAvatar, CarriedBotAvatar } from '@/components/bots/BotAvatar'
import { overlapCutoutMask } from '@/lib/overlap-cutout-mask'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { isSelfNamedScriptSender } from '../../../../../../shared/agent-session/view/messages/folded-mail-card'
import { useAgentMessageSenderBot } from '../agent-senders/native-chat-agent-message-sender-label'
import { useAgentMessageSenderView } from '../agent-senders/native-chat-agent-message-sender-view'

const STACK_SIZE = 4.5
const STACK_STEP = 3.25
const STACK_GAP = 0.375
const STACK_UNIT = 'var(--spacing)'
const BOT_STACK_TILE = 'size-4.5 rounded-full border-0 text-3xs'

export type FoldedIconStackItem = {
  key: string
  icon: React.ReactNode
  mark?: string
}

function stackLength(steps: number): string {
  return `calc(${steps} * ${STACK_UNIT})`
}

/** Stacked bare icons plus an optional "+N" chip, using overlapCutoutMask so the gap between
 *  overlapping marks matches any row or hover background and scales with chat text size. */
export function FoldedIconStack({
  items,
  overflow = 0,
  testId,
  markStack
}: {
  items: readonly FoldedIconStackItem[]
  overflow?: number
  testId?: string
  markStack?: boolean
}): React.JSX.Element {
  const slotCount = items.length + (overflow > 0 ? 1 : 0)
  const slots = Array.from({ length: slotCount }, (_, index) => ({
    x: index * STACK_STEP,
    y: 0,
    size: STACK_SIZE
  }))
  const width = slotCount > 0 ? (slotCount - 1) * STACK_STEP + STACK_SIZE : STACK_SIZE
  return (
    <span
      className="relative block shrink-0"
      style={{ width: stackLength(width), height: stackLength(STACK_SIZE) }}
      data-testid={testId}
      data-native-chat-bot-fold-marks={markStack ? '' : undefined}
    >
      {items.map((item, index) => (
        <span
          key={item.key}
          data-native-chat-bot-fold-mark={item.mark}
          className="absolute flex items-center justify-center rounded-full"
          style={{
            left: stackLength(slots[index]!.x),
            top: 0,
            width: stackLength(STACK_SIZE),
            height: stackLength(STACK_SIZE),
            ...overlapCutoutMask(slots[index]!, slots.slice(index + 1), STACK_GAP, STACK_UNIT)
          }}
        >
          {item.icon}
        </span>
      ))}
      {overflow > 0 ? (
        <span
          data-testid="folded-mail-icon-overflow"
          className="absolute flex items-center justify-center rounded-full bg-muted text-3xs font-semibold tabular-nums text-chat-foreground-faint"
          style={{
            left: stackLength(slots[items.length]!.x),
            top: 0,
            width: stackLength(STACK_SIZE),
            height: stackLength(STACK_SIZE)
          }}
        >
          +{overflow}
        </span>
      ) : null}
    </span>
  )
}

/** Stacked distinct sender icons (max 5) plus an optional "+N" chip, using overlapCutoutMask so
 *  the gap between overlapping marks matches any row or hover background. */
export function FoldedMailIconStack({
  senders,
  overflow,
  worktreeId,
  target
}: {
  senders: readonly AgentMessageSender[]
  overflow: number
  worktreeId: string | null
  target?: RuntimeClientTarget
}): React.JSX.Element {
  return (
    <FoldedIconStack
      testId="folded-mail-icon-stack"
      overflow={overflow}
      items={senders.map((sender) => ({
        key: sender.party.address,
        icon: (
          <FoldedMailSenderGlyph
            sender={sender}
            worktreeId={worktreeId}
            target={target}
            size={14}
            botTileClassName={BOT_STACK_TILE}
          />
        )
      }))}
    />
  )
}

export function FoldedMailSenderGlyph({
  sender,
  worktreeId,
  target,
  size,
  botTileClassName
}: {
  sender: AgentMessageSender
  worktreeId: string | null
  target?: RuntimeClientTarget
  size: number
  botTileClassName: string
}): React.JSX.Element {
  const bot = useAgentMessageSenderBot(sender, worktreeId, target)
  const view = useAgentMessageSenderView(sender, worktreeId, target)
  if (bot) {
    return <BotAvatar bot={bot} className={botTileClassName} />
  }
  if (sender.bot) {
    return (
      <CarriedBotAvatar
        name={sender.name ?? ''}
        avatar={sender.botAvatar ?? null}
        className={botTileClassName}
      />
    )
  }
  if (!view.agentType && isSelfNamedScriptSender(sender)) {
    const iconSize = Math.max(10, size - 4)
    return (
      <span
        className="flex items-center justify-center rounded-[4px] bg-muted text-chat-foreground-faint"
        style={{ width: size + 2, height: size + 2 }}
      >
        <Terminal style={{ width: iconSize, height: iconSize }} aria-hidden />
      </span>
    )
  }
  return <AgentTypeIcon agentType={view.agentType} size={size} />
}
