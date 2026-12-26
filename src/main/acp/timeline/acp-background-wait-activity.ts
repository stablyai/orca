// Emit passive background-wait activity when a model step finishes while background work still runs.

import type { AgentSessionTurnBackgroundWaitActivity } from '#shared/agent-session/agent-session-wire'
import {
  formatNativeChatBackgroundWaitLabel,
  sameNativeChatBackgroundWait
} from '#shared/native-chat/transcript/turns/native-chat-background-wait-status'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpBackgroundTaskTimeline } from './acp-background-task-timeline'
import { hasStructuredPlanSteps } from './acp-plan-update'
import type { AcpSubagents } from './acp-subagents'
import type { AcpTimelineOwnership } from './acp-timeline-ownership'

function startsModelStep(update: SessionUpdate, dialect: AcpDialect): boolean {
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    return update.content.type !== 'text' || update.content.text.length > 0
  }
  return (
    update.sessionUpdate === 'tool_call' ||
    update.sessionUpdate === 'plan' ||
    (dialect.structuredPlanTasks === true &&
      update.sessionUpdate === 'plan_update' &&
      hasStructuredPlanSteps(update))
  )
}

export class AcpBackgroundWaitActivity {
  private activeTurn?: string
  private modelStepEndedTurn?: string
  private published?: AgentSessionTurnBackgroundWaitActivity
  private retryActive = false

  constructor(
    private readonly context: {
      readonly dialect: AcpDialect
      readonly ownership: Pick<AcpTimelineOwnership, 'tools'>
      readonly backgroundTasks: Pick<AcpBackgroundTaskTimeline, 'liveRunningSummary'>
      readonly subagents: Pick<AcpSubagents, 'workingCount'>
    }
  ) {}

  afterUpdate(
    update: SessionUpdate,
    turn: string | undefined,
    activeTurn: string | undefined
  ): ProviderTimelineEvent[] {
    const { dialect, ownership } = this.context
    if (!dialect.usageEndsModelStep) {
      return []
    }
    if (startsModelStep(update, dialect)) {
      this.modelStepEndedTurn = undefined
      return this.clearPublished()
    }
    if (update.sessionUpdate === 'usage_update') {
      if (turn === undefined || turn !== activeTurn || ownership.tools.running(turn)) {
        this.modelStepEndedTurn = undefined
        return this.clearPublished()
      }
      this.modelStepEndedTurn = turn
      return this.sync(activeTurn)
    }
    if (update.sessionUpdate === 'tool_call_update') {
      return this.sync(activeTurn)
    }
    return []
  }

  sync(activeTurn: string | undefined): ProviderTimelineEvent[] {
    const { dialect, ownership, backgroundTasks, subagents } = this.context
    if (!dialect.usageEndsModelStep) {
      return []
    }
    if (this.retryActive) {
      this.published = undefined
      return []
    }
    if (
      activeTurn === undefined ||
      this.modelStepEndedTurn !== activeTurn ||
      ownership.tools.running(activeTurn)
    ) {
      return this.clearPublished()
    }
    const tasks = backgroundTasks.liveRunningSummary()
    const workingSubagents = subagents.workingCount
    if (tasks.count === 0 && workingSubagents === 0) {
      return this.clearPublished()
    }
    const next: AgentSessionTurnBackgroundWaitActivity = {
      backgroundTasks: tasks.count,
      subagents: workingSubagents,
      ...(tasks.count > 0 && tasks.commandsOnly ? { commandsOnly: true } : {})
    }
    if (sameNativeChatBackgroundWait(this.published, next)) {
      return []
    }
    this.published = next
    return [
      {
        type: 'activity',
        text: formatNativeChatBackgroundWaitLabel(next),
        backgroundWait: next,
        passive: true
      }
    ]
  }

  withAfterUpdate(
    events: ProviderTimelineEvent[],
    update: SessionUpdate,
    turn: string | undefined,
    activeTurn: string | undefined
  ): ProviderTimelineEvent[] {
    const wait = this.afterUpdate(update, turn, activeTurn)
    return wait.length > 0 ? [...events, ...wait] : events
  }

  withSync(
    events: ProviderTimelineEvent[],
    activeTurn: string | undefined
  ): ProviderTimelineEvent[] {
    const wait = this.sync(activeTurn)
    return wait.length > 0 ? [...events, ...wait] : events
  }

  isRetryActive(): boolean {
    return this.retryActive
  }

  setRetryActive(active: boolean): void {
    this.retryActive = active
    if (active) {
      this.published = undefined
    }
  }

  onActiveTurn(turn: string | undefined): void {
    if (this.activeTurn !== turn) {
      this.reset()
      this.activeTurn = turn
    }
  }

  reset(): void {
    this.activeTurn = undefined
    this.modelStepEndedTurn = undefined
    this.published = undefined
    this.retryActive = false
  }

  private clearPublished(): ProviderTimelineEvent[] {
    if (!this.published || this.retryActive) {
      this.published = undefined
      return []
    }
    this.published = undefined
    return [{ type: 'activity', text: null, passive: true }]
  }
}
