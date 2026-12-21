import type { AcpDialectNotification } from '../acp-dialects/acp-dialect'
import type { SessionNotification, SessionUpdate } from '../generated/acp-protocol.generated'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  AcpPrefilledThinkStream,
  type AcpThinkFallbackSegment
} from './acp-prefilled-think-splitter'

type AssistantTextUpdate = Extract<SessionUpdate, { sessionUpdate: 'agent_message_chunk' }> & {
  content: { type: 'text'; text: string }
}

type PendingAssistantThink = {
  key: string
  stream: AcpPrefilledThinkStream
  standard: SessionNotification
  update: AssistantTextUpdate
  turn: string | undefined
  at: number
  join: ProviderTimelineJoin
}

type AssistantThinkEntry = {
  standard: SessionNotification
  update: SessionUpdate | undefined
  turn: string | undefined
  at: number
  join: ProviderTimelineJoin
}

type EmitStandard = (entry: {
  standard: SessionNotification
  turn: string | undefined
  at: number
  join: ProviderTimelineJoin
}) => ProviderTimelineEvent[]

type PrefilledThinkHost = {
  dialect?: { splitPrefilledThink?: true }
  onBufferedAssistantText?: () => void
}

function isAssistantTextUpdate(update: SessionUpdate | undefined): update is AssistantTextUpdate {
  return update?.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
}

function assistantThinkKey(update: AssistantTextUpdate): string {
  return update.messageId ? `named:${update.messageId}` : 'anonymous'
}

function syntheticAssistantTextUpdate(
  update: AssistantTextUpdate,
  channel: AcpThinkFallbackSegment['channel'],
  text: string
): SessionUpdate {
  const content = { ...update.content, type: 'text' as const, text }
  return channel === 'reasoning'
    ? { ...update, sessionUpdate: 'agent_thought_chunk', content }
    : { ...update, sessionUpdate: 'agent_message_chunk', content }
}

export class AcpPrefilledThinkAssistant {
  private active: PendingAssistantThink | null = null

  constructor(
    private readonly host: PrefilledThinkHost,
    private readonly emitStandard: EmitStandard
  ) {}

  beforeUpdate(
    update: SessionUpdate | undefined,
    extension: AcpDialectNotification | undefined
  ): ProviderTimelineEvent[] {
    if (!this.enabled || !this.active || !this.shouldFlushBefore(update, extension)) {
      return []
    }
    return this.flush()
  }

  emit(entry: AssistantThinkEntry): ProviderTimelineEvent[] {
    if (!this.enabled || !isAssistantTextUpdate(entry.update)) {
      return this.emitStandard(entry)
    }
    const update = entry.update
    const key = assistantThinkKey(update)
    let active = this.active
    if (!active || active.key !== key) {
      const carried = active ? this.emitSegments(active, active.stream.flush()) : []
      active = {
        key,
        stream: new AcpPrefilledThinkStream(),
        standard: entry.standard,
        update,
        turn: entry.turn,
        at: entry.at,
        join: entry.join
      }
      this.active = active
      return [...carried, ...this.pushAssistantThink(active, update.content.text)]
    }
    active.standard = entry.standard
    active.update = update
    active.turn = entry.turn
    active.at = entry.at
    active.join = entry.join
    return this.pushAssistantThink(active, update.content.text)
  }

  flush(): ProviderTimelineEvent[] {
    const active = this.active
    if (!active) {
      return []
    }
    this.active = null
    return this.emitSegments(active, active.stream.flush())
  }

  dispose(): void {
    this.active = null
  }

  private get enabled(): boolean {
    return this.host.dialect?.splitPrefilledThink === true
  }

  private shouldFlushBefore(
    update: SessionUpdate | undefined,
    extension: AcpDialectNotification | undefined
  ): boolean {
    const active = this.active
    if (!active) {
      return false
    }
    if (extension?.end !== undefined) {
      return true
    }
    if (!update) {
      return false
    }
    if (isAssistantTextUpdate(update)) {
      return active.key !== assistantThinkKey(update)
    }
    if (update.sessionUpdate === 'agent_message_chunk') {
      return true
    }
    return (
      update.sessionUpdate === 'agent_thought_chunk' ||
      update.sessionUpdate === 'user_message_chunk' ||
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'plan'
    )
  }

  private pushAssistantThink(active: PendingAssistantThink, text: string): ProviderTimelineEvent[] {
    const segments = active.stream.push(text)
    if (segments.length === 0) {
      this.host.onBufferedAssistantText?.()
    }
    return this.emitSegments(active, segments)
  }

  private emitSegments(
    entry: PendingAssistantThink,
    segments: readonly AcpThinkFallbackSegment[]
  ): ProviderTimelineEvent[] {
    const events: ProviderTimelineEvent[] = []
    for (const segment of segments) {
      if (!segment.text) {
        continue
      }
      const update = syntheticAssistantTextUpdate(entry.update, segment.channel, segment.text)
      events.push(
        ...this.emitStandard({
          standard: { ...entry.standard, update },
          turn: entry.turn,
          at: entry.at,
          join: entry.join
        })
      )
    }
    return events
  }
}
