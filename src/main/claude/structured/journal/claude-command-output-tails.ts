import { MAX_TOOL_DETAIL_LENGTH } from '#shared/native-chat/tools/native-chat-tool-summary'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { digestPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { STREAMED_TEXT_CHECKPOINT_MIN_INTERVAL_MS } from '../../../native-chat/agent-session-wire/journal-ingress/streamed-text-checkpoint-gate'
import type { ClaudeRowStamp } from '../../subagents/claude-provisional-row-corrections'
import { isClaudeCommandTool } from './claude-command-outcome'
import { locateClaudeTaskOutput, readClaudeTaskOutputTail } from './claude-command-output-file'
import {
  claudeText,
  claudeToolBody,
  claudeToolIdentity,
  type ClaudeToolUse
} from './claude-structured-item-translation'

const MAX_TAILS = 8
const MAX_LOCATE_ATTEMPTS = 5

type Tail = { timer?: ReturnType<typeof setTimeout>; stopped: boolean }

/** Shows a running command's newest output from the file Claude keeps for it, and its final time.
 *  Claude itself sends output only once the command ended. */
export class ClaudeCommandOutputTails {
  private readonly tails = new Map<string, Tail>()
  private readonly durations = new Map<string, number>()

  constructor(
    private readonly deps: {
      sink: StructuredAgentSessionEventSink
      tools: ReadonlyMap<string, ClaudeToolUse>
      root: () => string | null
      stampFor: (toolUseId: string) => ClaudeRowStamp
    }
  ) {}

  observe(message: Record<string, unknown>): void {
    const toolUseId = message.type === 'system' ? claudeText(message.tool_use_id) : null
    const tool = toolUseId ? this.deps.tools.get(toolUseId) : undefined
    if (!toolUseId || !tool || !isClaudeCommandTool(tool)) {
      return
    }
    if (message.subtype === 'task_notification' && typeof message.duration_ms === 'number') {
      this.durations.set(toolUseId, message.duration_ms)
    } else if (message.subtype === 'task_started' && message.is_backgrounded !== true) {
      const taskId = claudeText(message.task_id)
      const sessionId = claudeText(message.session_id)
      const root = this.deps.root()
      if (
        taskId &&
        sessionId &&
        root &&
        this.tails.size < MAX_TAILS &&
        !this.tails.has(toolUseId)
      ) {
        const tail: Tail = { stopped: false }
        this.tails.set(toolUseId, tail)
        void this.follow(tail, tool, { root, taskId, sessionId })
      }
    }
  }

  /** The command ended: nothing may write its row as running again. */
  end(toolUseId: string): { durationMs?: number } {
    this.stop(toolUseId)
    const durationMs = this.durations.get(toolUseId)
    this.durations.delete(toolUseId)
    return durationMs === undefined ? {} : { durationMs }
  }

  stopAll(): void {
    for (const id of this.tails.keys()) {
      this.stop(id)
    }
    this.durations.clear()
  }

  private stop(toolUseId: string): void {
    const tail = this.tails.get(toolUseId)
    if (tail) {
      tail.stopped = true
      clearTimeout(tail.timer)
      this.tails.delete(toolUseId)
    }
  }

  private async follow(
    tail: Tail,
    tool: ClaudeToolUse,
    task: { root: string; taskId: string; sessionId: string }
  ): Promise<void> {
    let file: string | null = null
    let shown = -1
    for (let attempt = 0; !tail.stopped; attempt += 1) {
      file ??= await locateClaudeTaskOutput(task.root, task.sessionId, task.taskId)
      if (!file && attempt + 1 >= MAX_LOCATE_ATTEMPTS) {
        break
      }
      const read = file ? await readClaudeTaskOutputTail(file, MAX_TOOL_DETAIL_LENGTH) : null
      if (tail.stopped) {
        return
      }
      if (read && read.size !== shown && read.size > 0) {
        shown = read.size
        this.write(tool, task.sessionId, read)
      }
      await new Promise<void>((resolve) => {
        tail.timer = setTimeout(resolve, STREAMED_TEXT_CHECKPOINT_MIN_INTERVAL_MS)
        tail.timer.unref?.()
      })
    }
    this.stop(tool.id)
  }

  private write(
    tool: ClaudeToolUse,
    sessionId: string,
    read: { text: string; size: number }
  ): void {
    const identity = claudeToolIdentity(sessionId, tool.id)
    const body = {
      ...claudeToolBody({ tool }),
      output: {
        head: read.text,
        byteLength: read.size,
        digest: digestPayload(read.text),
        truncated: read.size > Buffer.byteLength(read.text)
      }
    }
    this.deps.sink.appendItem(identity, body, this.deps.stampFor(tool.id)(identity, body))
    this.deps.sink.publish()
  }
}
