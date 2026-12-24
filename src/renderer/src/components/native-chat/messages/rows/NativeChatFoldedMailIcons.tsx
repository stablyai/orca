import {
  agentMessageSenderKey,
  senderBotMark
} from '../../../../../../shared/agent-session/view/messages/agent-message-sender-bot'
import { Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { BotAvatar, CarriedBotAvatar } from '@/components/bots/BotAvatar'
import { overlapCutoutMask } from '@/lib/overlap-cutout-mask'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { isSelfNamedScriptSender } from '../../../../../../shared/agent-session/view/messages/folded-mail-card'
import { useAgentMessageSenderBot } from '../agent-senders/native-chat-agent-message-sender-label'
import { useAgentMessageSenderView } from '../agent-senders/native-chat-agent-message-sender-view'

const STACK_SIZE = 18
const STACK_STEP = 13
const STACK_GAP = 1.5
const SPACING_PX = 4
const BOT_STACK_TILE = 'size-[18px] rounded-full border-0 text-3xs'

export type FoldedIconStackItem = {
  key: string
  icon: React.ReactNode
}

function stackLength(value: number, unit?: string): number | string {
  return unit ? `calc(${value} * ${unit})` : value
}

/** Stacked icons plus an optional "+N" chip, using overlapCutoutMask so the gap between
 *  overlapping marks matches any row or hover background. Callers pass `unit="var(--spacing)"`
 *  when their icons scale with chat text size, or omit it for fixed-px icons. */
export function FoldedIconStack({
  items,
  overflow = 0,
  unit,
  slotClassName,
  testId
}: {
  items: readonly FoldedIconStackItem[]
  overflow?: number
  unit?: string
  slotClassName?: string
  testId?: string
}): React.JSX.Element {
  const scale = unit ? 1 / SPACING_PX : 1
  const size = STACK_SIZE * scale
  const step = STACK_STEP * scale
  const gap = STACK_GAP * scale
  const slotCount = items.length + (overflow > 0 ? 1 : 0)
  const slots = Array.from({ length: slotCount }, (_, index) => ({
    x: index * step,
    y: 0,
    size
  }))
  const width = slotCount > 0 ? (slotCount - 1) * step + size : size
  const slotClasses = slotClassName
    ? `absolute flex items-center justify-center rounded-full ${slotClassName}`
    : 'absolute flex items-center justify-center rounded-full'
  return (
    <span
      className="relative block shrink-0"
      style={{ width: stackLength(width, unit), height: stackLength(size, unit) }}
      data-testid={testId}
    >
      {items.map((item, index) => (
        <span
          key={item.key}
          className={slotClasses}
          style={{
            left: stackLength(slots[index]!.x, unit),
            top: 0,
            width: stackLength(size, unit),
            height: stackLength(size, unit),
            ...overlapCutoutMask(slots[index]!, slots.slice(index + 1), gap, unit)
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
            left: stackLength(slots[items.length]!.x, unit),
            top: 0,
            width: stackLength(size, unit),
            height: stackLength(size, unit)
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
      slotClassName="bg-chat-pane"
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
  const mark = senderBotAvatar(sender, bot, botTileClassName)
  if (mark) {
    return mark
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

export function senderBotAvatar(
  sender: AgentMessageSender | undefined,
  bot: ReturnType<typeof useAgentMessageSenderBot>,
  className: string,
  enlargeKey?: string
) {
  // Keyed by the sender, not the bot: the lone row and a fold host derive the same key from
  // the same sender, and fold hosts clear that key when the fold opens.
  const senderDisclosureId = agentMessageSenderKey(sender) || undefined
  return senderBotMark(
    sender,
    bot ? (
      <BotAvatar
        bot={bot}
        className={className}
        enlargeKey={enlargeKey}
        disclosureId={senderDisclosureId}
      />
    ) : null,
    (identity) => (
      <CarriedBotAvatar
        {...identity}
        enlargeKey={enlargeKey}
        disclosureId={senderDisclosureId}
        className={className}
      />
    )
  )
}
