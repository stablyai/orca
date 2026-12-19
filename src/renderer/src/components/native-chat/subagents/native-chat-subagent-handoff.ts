// What the main agent asked a subagent to do and, for Claude, the reply its spawn call returned.

import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexCollabRowAgentIds } from '../../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import {
  isSubagentBlock,
  isToolCallBlock,
  type NativeChatMessage
} from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatSubagentRow } from '../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { pairNativeChatToolResults } from '../../../../../shared/native-chat/tools/native-chat-tool-pairing'

export type NativeChatSubagentHandoff = {
  prompt: string | null
  /** The spawn call's result: Claude's `Agent` call returns the subagent's whole final reply. */
  reply: string | null
  /** The spawn call's result when it reports a failure instead. */
  error: string | null
}

const NO_HANDOFF: NativeChatSubagentHandoff = { prompt: null, reply: null, error: null }

/** Claude names the spawning `Agent` call as the run of the subagent's newest revision. */
function spawnRunOf(
  journalItems: readonly AgentJournalRenderItem[] | undefined,
  agentId: string
): string | undefined {
  for (let index = (journalItems?.length ?? 0) - 1; index >= 0; index -= 1) {
    const body = journalItems![index]!.body
    if (body.kind !== 'message') {
      continue
    }
    const block = body.blocks.find(
      (candidate) => isSubagentBlock(candidate) && candidate.id === agentId
    )
    if (block && isSubagentBlock(block) && block.run !== undefined) {
      return block.run
    }
  }
  return undefined
}

/** Claude frames the report it hands back: a column-zero `[Subagent hand-back]` line, then every report line indented two spaces. */
function handBackReport(output: string): string {
  const lines = output.split('\n')
  const frame = lines.findLastIndex((line) => line.startsWith('[Subagent hand-back]'))
  return frame === -1
    ? output.trim()
    : lines
        .slice(frame + 1)
        .map((line) => line.replace(/^ {2}/, ''))
        .join('\n')
        .trim()
}

function textField(input: unknown, key: string): string | null {
  const value = typeof input === 'object' && input !== null ? Reflect.get(input, key) : null
  return typeof value === 'string' && value.trim() ? value : null
}

/** Claude and Codex name it `prompt`; Pi's `subagent` call names it `task`, which some models nest under `args`. */
function promptOf(input: unknown): string | null {
  const nested = typeof input === 'object' && input !== null ? Reflect.get(input, 'args') : null
  return textField(input, 'prompt') ?? textField(input, 'task') ?? textField(nested, 'task')
}

/** A pre-2.1.77 Claude `Agent({ resume, prompt })` carries the follow-up, not the assignment. */
function assignmentOf(input: unknown): string | null {
  return typeof input === 'object' && input !== null && 'resume' in input ? null : promptOf(input)
}

/** A resumed subagent's launch prompt is on the call named by its first run's rows. */
function launchPromptOf(
  journalItems: readonly AgentJournalRenderItem[] | undefined,
  agentId: string
): string | null {
  const items = journalItems ?? []
  const first = items.findIndex(
    (item) =>
      item.agentId === agentId &&
      item.producerKind !== 'background' &&
      (item.attempt ?? 1) === 1 &&
      item.providerParentRef !== undefined
  )
  if (first === -1) {
    return null
  }
  const { providerParentRef, parentAgentId } = items[first]!
  for (let index = first - 1; index >= 0; index -= 1) {
    const { agentId: owner, body } = items[index]!
    if (owner === parentAgentId && body.kind === 'tool-call' && body.callId === providerParentRef) {
      return promptOf(body.input)
    }
  }
  return null
}

/** The spawn call is Claude's call named by the run, or the Codex `spawn_agent` call naming the child. */
export function nativeChatSubagentHandoff({
  agentId,
  journalItems,
  conversation,
  subagentRows
}: {
  agentId: string
  journalItems: readonly AgentJournalRenderItem[] | undefined
  conversation: readonly NativeChatMessage[]
  subagentRows: ReadonlyMap<string, readonly NativeChatSubagentRow[]>
}): NativeChatSubagentHandoff {
  const run = spawnRunOf(journalItems, agentId)
  const spawners = [
    conversation,
    ...Array.from(subagentRows.values(), (rows) => rows.map(({ message }) => message))
  ]
  for (const messages of spawners) {
    for (const message of messages) {
      for (const block of message.blocks) {
        if (!isToolCallBlock(block)) {
          continue
        }
        if (run !== undefined && block.callId === run) {
          const result = pairNativeChatToolResults(message.blocks).resultByCall.get(block)
          const text = (result && handBackReport(result.output)) || null
          return {
            prompt:
              assignmentOf(block.input) ??
              launchPromptOf(journalItems, agentId) ??
              promptOf(block.input),
            reply: result?.isError ? null : text,
            error: result?.isError ? text : null
          }
        }
        if (block.name === 'spawn_agent' && codexCollabRowAgentIds(block.input).includes(agentId)) {
          return { prompt: promptOf(block.input), reply: null, error: null }
        }
      }
    }
  }
  const prompt = launchPromptOf(journalItems, agentId)
  return prompt === null ? NO_HANDOFF : { ...NO_HANDOFF, prompt }
}
