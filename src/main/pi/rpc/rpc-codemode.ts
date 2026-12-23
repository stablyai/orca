import type {
  AgentJournalBoundedPayload,
  AgentJournalToolCallItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  codemodeContentText,
  codemodeMetadataFromResult,
  stripCodemodeResultHeader,
  type NativeChatCodemodeMetadata
} from '../../../shared/native-chat/tools/native-chat-codemode'
import { journalToolPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { PiRpcToolEvent } from './rpc-protocol'

const MAX_REMEMBERED_NESTED_PARENTS = 64
const MAX_REMEMBERED_NESTED_CALLS = 256

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export type PiRpcCodemodeOutcome = {
  outputText: string | undefined
  metadata: NativeChatCodemodeMetadata
}

/** Keeps Pi codemode nested calls inside their parent row and normalizes the script result. */
export class PiRpcCodemode {
  private readonly nestedArguments = new Map<string, Map<string, unknown>>()

  clear(): void {
    this.nestedArguments.clear()
  }

  /** Nested events are parent metadata, never transcript rows; return true when consumed. */
  nestedEvent(event: PiRpcToolEvent): boolean {
    const parentToolCallId = event.parentToolCallId
    if (parentToolCallId === undefined || parentToolCallId === '') {
      return false
    }
    if (event.args !== undefined) {
      this.remember(parentToolCallId, event.toolCallId, event.args)
    }
    return true
  }

  startTopLevel(toolCallId: string): void {
    this.nestedArguments.delete(toolCallId)
  }

  outcome(
    event: PiRpcToolEvent,
    result: unknown,
    state: 'running' | 'completed' | 'failed',
    heldOutput: string | undefined,
    previousMetadata: NativeChatCodemodeMetadata | undefined,
    durationMs: number | undefined
  ): PiRpcCodemodeOutcome {
    const resultRecord = asRecord(result)
    const contentInfo =
      typeof result === 'string'
        ? { text: result, present: result.length > 0 }
        : resultRecord
          ? codemodeContentText(resultRecord.content)
          : { text: '', present: false }
    let outputText: string | undefined
    if (result === undefined) {
      outputText = heldOutput
    } else if (contentInfo.present) {
      // Pi's header is display chrome; keep the script's own output and error text.
      outputText = stripCodemodeResultHeader(contentInfo.text)
    } else {
      // Running snapshots carry details.calls with empty content; never wipe an earlier output.
      outputText = undefined
    }
    const parsedMetadata =
      result === undefined ||
      (resultRecord?.details === undefined && resultRecord?.nestedCalls === undefined)
        ? undefined
        : codemodeMetadataFromResult({
            details: resultRecord.details,
            nestedCalls: resultRecord.nestedCalls,
            durationMs,
            argsById: this.nestedArguments.get(event.toolCallId)
          })
    if (state !== 'running') {
      this.nestedArguments.delete(event.toolCallId)
    }
    return {
      outputText,
      metadata: parsedMetadata ?? previousMetadata ?? { calls: [] }
    }
  }

  private remember(parentToolCallId: string, toolCallId: string, args: unknown): void {
    let calls = this.nestedArguments.get(parentToolCallId)
    if (!calls) {
      if (this.nestedArguments.size >= MAX_REMEMBERED_NESTED_PARENTS) {
        return
      }
      calls = new Map()
      this.nestedArguments.set(parentToolCallId, calls)
    }
    if (calls.size < MAX_REMEMBERED_NESTED_CALLS || calls.has(toolCallId)) {
      calls.set(toolCallId, args)
    }
  }
}

export function piRpcOutputPayload(input: {
  outputText: string | undefined
  previous: AgentJournalToolCallItem | undefined
  running: boolean
  resultUndefined: boolean
  codemode: boolean
}): AgentJournalBoundedPayload | undefined {
  if (input.codemode) {
    return input.outputText !== undefined
      ? journalToolPayload(input.outputText, input.running)
      : input.previous?.output
  }
  if (input.outputText === undefined) {
    return input.previous?.output
  }
  if (input.running && input.resultUndefined && input.previous?.output) {
    return input.previous.output
  }
  return journalToolPayload(input.outputText, input.running)
}
