import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { itemBlocks } from '#shared/agent-session/view/structured-agent-session-item-blocks'
import { isCodexScriptItemId } from '#shared/native-chat/tools/native-chat-codex-script-rows'
import { codexRolloutItem } from '../../codex/history/rollouts/codex-rollout-item-projection'
import { codexImageItemBody } from '../../codex/structured/items/codex-image-item-translation'
import { codexItemBody } from '../../codex/structured/items/codex-structured-item-translation'

const SCRIPT_ITEM_TYPES = new Set(['CommandExecution', 'FileChange', 'McpToolCall'])

/** Outside a script the response records already show the same call, so only script items count. */
export function codexScriptItemMessage(
  item: Record<string, unknown>,
  id: string,
  timestamp: number | null
): NativeChatMessage | null {
  if (!isCodexScriptItemId(id) || !SCRIPT_ITEM_TYPES.has(String(item.type))) {
    return null
  }
  const source = codexRolloutItem(item)
  const body = source && codexItemBody(source)
  const row = body && itemBlocks({ itemId: id, revision: 1, sequence: 1, observedAt: 0, body })
  if (!row) {
    return null
  }
  const [call] = row.blocks
  // A silent failure has no output to carry the error.
  if (row.blocks.length === 1 && call?.type === 'tool-call' && call.state === 'failed') {
    const output = call.exitCode === undefined ? 'Failed' : `Exit code ${call.exitCode}`
    row.blocks.push({ type: 'tool-result', output, callId: call.callId, isError: true })
  }
  return { id, role: row.role, blocks: row.blocks, timestamp, source: 'transcript' }
}

export function codexGeneratedImage(
  raw: Record<string, unknown>,
  id: string,
  timestamp: number | null
): NativeChatMessage | null {
  const item = typeof raw.status === 'string' ? codexRolloutItem(raw) : null
  const blocks = item?.type === 'imageGeneration' ? codexImageItemBody(item).blocks : null
  return blocks ? { id, role: 'assistant', blocks, timestamp, source: 'transcript' } : null
}
