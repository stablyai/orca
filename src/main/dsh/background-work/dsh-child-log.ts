import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '#shared/agent-status/child-work/agent-status-child-work'
import { normalizeChildWorkText } from '#shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { AcpChildSessionReport } from '../../acp/acp-dialects/acp-dialect'
import { DshWorkReport } from '../../acp/acp-dialects/dsh-work-reports'
import type { SessionUpdate } from '../../acp/generated/acp-protocol.generated'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { decodeDshTranscriptLine } from '../dsh-session-transcript'
import { DSH_END_STATES, type DshLogRecord, type DshSessionLogTail } from './dsh-session-log-tail'

const LOST_LOG_MS = 5_000

const CHILD_RECORD = /"type":"(?:turn\/(?:start|end)|assistant\/message|tool\/(?:call|result))"/

const endSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      reason: z.object({ kind: z.string(), error: z.object({ message: z.string() }).nullish() })
    })
  })
)

/** One subagent, read from the log DeepSeek Harness keeps for it beside its parent's. */
export class DshChildLog {
  private shown = false
  private ended = false

  constructor(
    private readonly ids: { rootSessionId: string; agentId: string; label?: string },
    private readonly tail: DshSessionLogTail,
    private readonly since: number,
    private readonly emit: (report: DshWorkReport) => void,
    /** A subagent that runs elsewhere has no log here. */
    private waitUntil: number
  ) {}

  /** False once it has finished, or its log cannot be read. */
  async read(now: number): Promise<boolean> {
    const found = await this.tail.read(
      (line) => CHILD_RECORD.test(line),
      (record, line) => {
        const change = this.change(record, line)
        if (change && record.time >= this.since) {
          this.shown = true
          this.report(change)
        }
      }
    )
    if (found) {
      this.waitUntil = now + LOST_LOG_MS
    } else if (now >= this.waitUntil) {
      this.lost()
    }
    return !this.ended
  }

  /** Its log is gone or unreadable, so its end will never be known. */
  lost(): void {
    this.ended = true
    if (this.shown) {
      this.report({ state: 'unverifiable' })
    }
  }

  private report(change: Partial<AcpChildSessionReport>): void {
    this.emit(new DshWorkReport({ child: { ...this.ids, ...change } }))
  }

  private change(record: DshLogRecord, line: string): Partial<AcpChildSessionReport> | undefined {
    if (record.type === 'turn/start') {
      this.ended = false
      return { state: 'working', started: true }
    }
    if (record.type === 'turn/end') {
      this.ended = true
      const { kind, error } = endSchema.safeParse(record).data?.data.reason ?? { kind: '' }
      const state = DSH_END_STATES[kind]
      if (state) {
        return { state }
      }
      const words = normalizeChildWorkText(error?.message, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
      return { state: 'failed', ...(words ? { error: words } : {}) }
    }
    const update = this.update(line)
    return update && { update: { sessionId: this.ids.rootSessionId, update } }
  }

  private update(line: string): SessionUpdate | undefined {
    const { agentId } = this.ids
    const row = decodeDshTranscriptLine(line, agentId)
    const block = row?.message.blocks[0]
    if (block?.type === 'text') {
      return {
        sessionUpdate: 'agent_message_chunk',
        messageId: `${agentId}:${row?.recordId}`,
        content: { type: 'text', text: block.text }
      }
    }
    if (block?.type === 'tool-call') {
      return {
        sessionUpdate: 'tool_call',
        toolCallId: `${agentId}:${block.callId}`,
        title: block.name,
        status: 'in_progress',
        rawInput: parseJsonObject(String(block.input))
      }
    }
    if (block?.type === 'tool-result') {
      return {
        sessionUpdate: 'tool_call_update',
        toolCallId: `${agentId}:${block.callId}`,
        status: block.isError ? 'failed' : 'completed',
        content: [{ type: 'content', content: { type: 'text', text: block.output } }]
      }
    }
    return undefined
  }
}
