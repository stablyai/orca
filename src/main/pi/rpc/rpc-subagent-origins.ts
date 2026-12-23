import { z } from 'zod'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  providerTimelineTurnKeyPart,
  providerTimelineKeyPart
} from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { PiRpcTurnDeps } from './rpc-session-contracts'
import type { PiRpcPromptDelivery } from './prompts/rpc-prompt-delivery'
import { piRpcMessageSchema } from './rpc-protocol'

const MAX_TRACKED_RUNS = 512
const runId = lazyZodSchema(() => z.string().min(1).max(256))
const launchDetails = lazyZodSchema(() =>
  z.object({ details: z.object({ runId, asyncId: runId }) })
)
const noticeDetails = lazyZodSchema(() =>
  z.object({ runs: z.array(z.object({ runId })).min(1).max(MAX_TRACKED_RUNS) })
)

function modifyingRun(toolName: unknown): boolean {
  return (
    toolName === 'codemode' ||
    (typeof toolName === 'string' &&
      [
        'subagent_steer',
        'subagent_reply',
        'subagent_resume',
        'subagent_workflow',
        'subagent_inspector',
        'subagent_child_command'
      ].includes(toolName))
  )
}

export class PiRpcSubagentOrigins {
  // Runs from one turn share its revocable origin, including runs launched before a steer.
  private readonly launches = new Map<string, { origin?: string } | null>()
  private wake: string | true | undefined
  private opener = false
  private clean?: { origin?: string }

  constructor(private readonly deps: PiRpcTurnDeps) {}

  accepting(opener: boolean): void {
    if (!opener) {
      this.clear()
    }
  }

  send(frame: JsonlRpcRecord, working: boolean): Promise<void> {
    if (typeof frame.message === 'string' && frame.message.trimStart().startsWith('/')) {
      this.launches.clear()
    }
    this.clear()
    return this.deps.send({ ...frame, streamingBehavior: working ? 'steer' : 'followUp' })
  }

  receive(
    frame: JsonlRpcRecord,
    active: string | undefined,
    delivery: PiRpcPromptDelivery,
    stopped: boolean
  ): void {
    // These tools can add private input to an already tracked run, including via an ID prefix.
    if (frame.type === 'tool_execution_start' && modifyingRun(frame.toolName)) {
      this.launches.clear()
      this.clear()
      return
    }
    if (this.deps.replaying?.() || this.deps.endedReplay || (stopped && active)) {
      this.clear()
      return
    }
    if (frame.type === 'agent_start') {
      if (active) {
        this.clear()
      } else {
        this.clean = undefined
        this.opener = delivery.holdsDispatch
        this.wake = !this.opener && !delivery.hasPendingAcknowledgement ? true : undefined
      }
    } else if (frame.type === 'message_end') {
      this.messageEnded(frame, Boolean(active))
    } else if (frame.type === 'tool_execution_end') {
      this.launch(frame, active)
    }
  }

  private messageEnded(frame: JsonlRpcRecord, active: boolean): void {
    const message = piRpcMessageSchema.safeParse(frame.message).data
    if (message?.role === 'system') {
      return
    }
    const details =
      message?.role === 'custom' &&
      message.customType === 'subagent-notify' &&
      noticeDetails.safeParse(message.details).data
    const ids = details ? details.runs.map(({ runId }) => runId) : []
    const origins = new Set(ids.map((id) => this.launches.get(id)?.origin))
    ids.forEach((id) => this.launches.delete(id))
    // Only the first user message or a proven idle notice can be the opener.
    if (this.opener && message?.role === 'user') {
      this.clean = {}
    } else if (this.wake === true) {
      this.wake =
        active && origins.size === 1 ? (origins.values().next().value ?? undefined) : undefined
    } else if (!message || message.role === 'user' || message.role === 'custom') {
      this.clear()
    }
    this.opener = false
  }

  private launch(frame: JsonlRpcRecord, active: string | undefined): void {
    if (frame.toolName !== 'subagent' || frame.isError === true || !active) {
      return
    }
    const details = launchDetails.safeParse(frame.result).data?.details
    const { openTurnId, openTurnIdentity } = this.deps.lane
    if (
      !details ||
      details.runId !== details.asyncId ||
      !openTurnIdentity ||
      !openTurnId ||
      providerTimelineTurnKeyPart(openTurnId) !== providerTimelineKeyPart(active)
    ) {
      return
    }
    const origin = agentJournalItemKey(openTurnIdentity)
    if (this.clean) {
      this.clean.origin = origin
    }
    const prior = this.launches.get(details.runId)
    this.launches.set(
      details.runId,
      this.clean && (prior === undefined || prior === this.clean) ? this.clean : null
    )
    if (this.launches.size > MAX_TRACKED_RUNS) {
      this.launches.delete(this.launches.keys().next().value!)
    }
  }

  clear(): void {
    this.wake = undefined
    this.opener = false
    if (this.clean) {
      this.clean.origin = undefined
      this.clean = undefined
    }
  }

  take(): string | undefined {
    const origin = typeof this.wake === 'string' ? this.wake : undefined
    this.clean = undefined
    this.clear()
    return origin
  }
}
