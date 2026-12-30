import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '#shared/agent-status/child-work/agent-status-child-work'
import { normalizeChildWorkText } from '#shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { AcpChildSessionReport } from '../../acp/acp-dialects/acp-dialect'
import { DshWorkReport } from '../../acp/acp-dialects/dsh-work-reports'
import type { SessionUpdate } from '../../acp/generated/acp-protocol.generated'
import { decodeDshTranscriptLine } from '../dsh-session-transcript'
import { parsedDshLine } from './dsh-background-work'
import type { DshSessionLogTail } from './dsh-session-log-tail'

const CHILD_RECORD = /"type":"(?:turn\/(?:start|end)|assistant\/message|tool\/(?:call|result))"/

const recordSchema = lazyZodSchema(() =>
  z.object({
    type: z.string(),
    time: z.number(),
    data: z.object({
      reason: z
        .object({ kind: z.string(), error: z.object({ message: z.string() }).nullish() })
        .optional()
    })
  })
)

/** One subagent, read from the log DeepSeek Harness keeps for it beside its parent's. */
export class DshChildLog {
  private working = true
  private found = false

  constructor(
    private readonly ids: { rootSessionId: string; agentId: string; label?: string },
    private readonly tail: DshSessionLogTail,
    private readonly since: number,
    /** A subagent that runs elsewhere has no log here. */
    private readonly giveUpAt: number
  ) {}

  get running(): boolean {
    return this.working
  }

  async read(now: number): Promise<DshWorkReport[]> {
    const lines = await this.tail.read((line) => CHILD_RECORD.test(line))
    this.found ||= lines.length > 0
    if (!this.found && now >= this.giveUpAt) {
      this.working = false
    }
    return lines.flatMap((line) => {
      const record = recordSchema.safeParse(parsedDshLine(line)).data
      const change = record && this.change(record, line)
      return change && record.time >= this.since
        ? [new DshWorkReport({ child: { ...this.ids, ...change } })]
        : []
    })
  }

  private change(
    { type, data }: z.infer<typeof recordSchema>,
    line: string
  ): Partial<AcpChildSessionReport> | undefined {
    if (type === 'turn/start') {
      this.working = true
      return { state: 'working', started: true }
    }
    if (type === 'turn/end') {
      this.working = false
      const { kind = '', error } = data.reason ?? {}
      if (kind === 'completed') {
        return { state: 'completed' }
      }
      if (kind === 'aborted' || kind === 'interrupted') {
        return { state: 'stopped' }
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
        rawInput: parsedDshLine(String(block.input))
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
