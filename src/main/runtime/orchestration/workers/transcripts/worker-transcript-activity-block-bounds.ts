import {
  normalizeBackgroundTaskKind,
  normalizeBackgroundTaskState
} from '../../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { normalizeSubagentState } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import {
  PI_GOAL_EVENT_FRAME_KIND,
  PI_GOAL_EVENT_FRAME_PROVIDER,
  piGoalEventSummaryText,
  readPiGoalEventFrame
} from '../../../../../shared/native-chat/transcript/notices/pi-goal-event'
import type {
  NativeChatBlock,
  NativeChatSubagentState
} from '../../../../../shared/native-chat/native-chat-types'

type WorkerTranscriptActivityBlock = Extract<
  NativeChatBlock,
  { type: 'text' | 'subagent-group' | 'subagent' | 'background-task' }
>

export type WorkerTranscriptActivityBlockBounders = {
  clipMetadata: (value: string) => string
  clipText: (value: string) => string
  boundEntryId: (value: string) => string
  markClipped: (warning: string) => void
}

const MAX_WORKER_TRANSCRIPT_SUBAGENTS = 64
const EMPTY_PROVIDER_FRAME_PAYLOAD = { head: '', byteLength: 0, digest: '', truncated: false }

export function boundWorkerTranscriptActivityBlock(
  block: WorkerTranscriptActivityBlock,
  bounders: WorkerTranscriptActivityBlockBounders
): NativeChatBlock {
  if (block.type === 'text') {
    const { providerFrame, ...textBlock } = block
    if (
      providerFrame &&
      providerFrame.provider === PI_GOAL_EVENT_FRAME_PROVIDER &&
      providerFrame.kind === PI_GOAL_EVENT_FRAME_KIND
    ) {
      // Strip the pi-goal frame on worker reads and project its full objective through clipText.
      const event = readPiGoalEventFrame(providerFrame)
      const workerText = event
        ? piGoalEventSummaryText(event, { objectiveSummary: event.objective ?? '' })
        : block.text
      return { ...textBlock, text: bounders.clipText(workerText) }
    }
    // Keep only bounded provider/kind metadata so wordless suppression stays intact without raw payloads.
    const safeFrame = providerFrame
      ? {
          provider: bounders.clipMetadata(providerFrame.provider),
          kind: bounders.clipMetadata(providerFrame.kind),
          payload: EMPTY_PROVIDER_FRAME_PAYLOAD
        }
      : undefined
    return {
      ...textBlock,
      ...(safeFrame ? { providerFrame: safeFrame } : {}),
      text: bounders.clipText(block.text)
    }
  }
  if (block.type === 'subagent-group') {
    const agents = block.agents.slice(0, MAX_WORKER_TRANSCRIPT_SUBAGENTS)
    if (agents.length < block.agents.length) {
      bounders.markClipped('Some subagents were omitted from oversized spawn groups.')
    }
    return {
      ...block,
      groupId: bounders.clipMetadata(block.groupId),
      agents: agents.map((agent) => ({
        ...agent,
        id: bounders.boundEntryId(agent.id),
        label: bounders.clipMetadata(agent.label),
        state: clipSubagentState(agent.state, bounders)
      }))
    }
  }
  if (block.type === 'subagent') {
    return {
      ...block,
      id: bounders.boundEntryId(block.id),
      label: bounders.clipMetadata(block.label),
      state: clipSubagentState(block.state, bounders),
      groupId: bounders.clipMetadata(block.groupId),
      ...(block.parentId !== undefined ? { parentId: bounders.boundEntryId(block.parentId) } : {}),
      ...(block.run !== undefined ? { run: bounders.clipMetadata(block.run) } : {})
    }
  }
  const { outputFile, ...carried } = block
  if (outputFile) {
    bounders.markClipped('Background task output paths were omitted from transcript output.')
  }
  return {
    ...carried,
    taskId: bounders.boundEntryId(block.taskId),
    kind: normalizeBackgroundTaskKind(bounders.clipMetadata(block.kind)),
    label: bounders.clipMetadata(block.label),
    state: normalizeBackgroundTaskState(bounders.clipMetadata(block.state)),
    ...(block.summary ? { summary: bounders.clipText(block.summary) } : {}),
    ...(block.error ? { error: bounders.clipText(block.error) } : {})
  }
}

function clipSubagentState(
  value: NativeChatSubagentState,
  bounders: WorkerTranscriptActivityBlockBounders
): NativeChatSubagentState {
  const clipped = bounders.clipMetadata(value)
  return clipped === value ? value : normalizeSubagentState(clipped)
}
