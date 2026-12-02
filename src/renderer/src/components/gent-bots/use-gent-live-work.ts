import { useMemo } from 'react'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatMessage,
  type NativeChatToolCallBlock
} from '../../../../shared/native-chat/native-chat-types'
import { nativeChatTurnFoldRow } from '../../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import { isNativeChatRowInLiveWorkingTurn } from '../../../../shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import type { BotChatIdentity } from '../bots/use-bot-chat-identity'
import type { GentLiveWork } from './gent-working-phrase'

type ShownRows = {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  structureMessages: readonly NativeChatMessage[] | undefined
}

/** The label of a helper (subagent) this row shows still at work, if any. */
function workingHelper(blocks: readonly NativeChatBlock[]): string | null {
  for (const block of blocks.toReversed()) {
    const agents =
      block.type === 'subagent' ? [block] : block.type === 'subagent-group' ? block.agents : []
    const working = agents.findLast((agent) => agent.state === 'working')
    if (working) {
      return working.label
    }
  }
  return null
}

function withoutRows<T>(list: readonly T[], tuckedKey: string): readonly T[] {
  if (!tuckedKey) {
    return list
  }
  const tucked = new Set(tuckedKey.split(',').map(Number))
  return list.filter((_, index) => !tucked.has(index))
}

/**
 * In a bot's chat the live turn's command rows step aside for the working line, which names the
 * newest step. Dropped before the slots are built, so the virtualized list leaves no gaps; once the
 * turn settles they come back, folded behind "Worked for…". A chat with no bot passes rows through.
 */
export function useGentLiveWork(
  shown: ShownRows,
  liveTurnKey: string | undefined,
  working: boolean,
  bot: BotChatIdentity | null | undefined
): ShownRows & { gentLive: GentLiveWork | null } {
  const gent = bot != null
  const { messages, turnKeys, structureMessages } = shown
  let latestCall: NativeChatToolCallBlock | null = null
  let runningCall: NativeChatToolCallBlock | null = null
  let helper: string | null = null
  let newest: GentLiveWork['newest'] = null
  let startedAt: number | null = null
  const tucked: number[] = []
  if (gent) {
    for (const [index, message] of messages.entries()) {
      const turnKey = turnKeys[index]
      // A helper started in an earlier turn can be what this one waits on.
      helper = workingHelper(message.blocks) ?? helper
      if (!isNativeChatRowInLiveWorkingTurn(turnKey, liveTurnKey, working)) {
        continue
      }
      if (message.role === 'user') {
        startedAt ??= message.timestamp
        continue
      }
      const row = nativeChatTurnFoldRow(message, turnKey, undefined)
      const call = message.blocks.findLast(isToolCallBlock)
      latestCall = call ?? latestCall
      runningCall =
        message.blocks.findLast(
          (block): block is NativeChatToolCallBlock =>
            isToolCallBlock(block) && block.state === 'running'
        ) ?? runningCall
      // Reasoning is the line's "Thinking", never the reply arriving; it folds away once settled too.
      if (message.role === 'reasoning') {
        newest = 'other'
        tucked.push(index)
        continue
      }
      if (row.rendersProse && row.replyEnd !== 'work') {
        newest = 'words'
      } else if (call) {
        newest = 'call'
      } else if (row.draws) {
        newest = 'other'
      }
      if (
        row.draws &&
        !row.rendersProse &&
        !row.asks &&
        !row.outlivesTurn &&
        !row.explainsTurn &&
        !row.reportsFailure &&
        !row.failedHook
      ) {
        tucked.push(index)
      }
    }
  }
  // A string key keeps the filtered lists stable while a reply streams and nothing new is tucked.
  const tuckedKey = tucked.join(',')
  const keptMessages = useMemo(() => withoutRows(messages, tuckedKey), [messages, tuckedKey])
  const keptTurnKeys = useMemo(() => withoutRows(turnKeys, tuckedKey), [turnKeys, tuckedKey])
  const keptStructure = useMemo(
    () => structureMessages && withoutRows(structureMessages, tuckedKey),
    [structureMessages, tuckedKey]
  )
  return {
    messages: keptMessages,
    turnKeys: keptTurnKeys,
    structureMessages: keptStructure,
    gentLive: gent ? { latestCall, runningCall, helper, newest, startedAt } : null
  }
}
