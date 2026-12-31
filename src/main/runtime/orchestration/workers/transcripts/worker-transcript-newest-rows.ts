import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  isCodexScriptItemId,
  withoutRecordedCodexScripts
} from '#shared/native-chat/tools/native-chat-codex-script-rows'
import { boundWorkerTranscriptNewest } from './worker-transcript-newest-bound'
import type { TranscriptTextForm } from './worker-transcript-payload'

export type NewestTranscriptRows = ReturnType<typeof boundWorkerTranscriptNewest> & {
  /** Every row of the read messages, before the bound. */
  rows: readonly NativeChatMessage[]
  /** How many of the newest read messages this page accounts for, dropped scripts included. */
  covered: number
}

/** Scripts go before the bound, which could clip the output that keeps a script row. */
export function boundNewestTranscriptRows(
  messages: readonly NativeChatMessage[],
  args: {
    agent: AgentType
    filePath: string
    textForm: TranscriptTextForm
    /** Each message's line start, when an older page continues below this one. */
    lineOffsets?: readonly number[]
  }
): NewestTranscriptRows {
  const { lineOffsets } = args
  const rows = withoutRecordedCodexScripts(messages, args.agent)
  const positions = rowPositions(messages, rows)
  const bound = boundWorkerTranscriptNewest(
    rows,
    args.filePath,
    args.textForm,
    lineOffsets && positions.map((position) => lineOffsets[position]!)
  )
  const cutRows = rows.length - bound.messages.length
  return { ...bound, rows, covered: messages.length - olderCount(messages, positions, cutRows) }
}

/** Scripts dropped between two pages: an output ends the older page's script, a call opens this one's. */
function olderCount(
  messages: readonly NativeChatMessage[],
  positions: readonly number[],
  cutRows: number
): number {
  if (cutRows === 0) {
    return 0
  }
  const start = positions[cutRows - 1]! + 1
  const between = messages.slice(start, positions[cutRows])
  return start + between.findLastIndex((message) => message.role === 'tool') + 1
}

/** Where each row sits in `messages`: scripts are gone, and a script's command may be a copy. */
function rowPositions(
  messages: readonly NativeChatMessage[],
  rows: readonly NativeChatMessage[]
): number[] {
  let position = -1
  return rows.map((row) => {
    do {
      position += 1
    } while (
      messages[position] !== row &&
      !(isCodexScriptItemId(row.id) && messages[position]!.id === row.id)
    )
    return position
  })
}
