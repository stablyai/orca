import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { itemBlocks } from '#shared/agent-session/view/structured-agent-session-item-blocks'
import { isCodexScriptItemId } from '#shared/native-chat/tools/native-chat-codex-script-rows'
import { codexRolloutItem } from '../../codex/history/rollouts/codex-rollout-item-projection'
import { codexImageItemBody } from '../../codex/structured/items/codex-image-item-translation'
import { codexItemBody } from '../../codex/structured/items/codex-structured-item-translation'

const SCRIPT_ITEM_TYPES = new Set(['CommandExecution', 'FileChange', 'McpToolCall'])

/** Plans live in completed items. For tools outside scripts the response records already show the call. */
export function codexCompletedItemMessage(
  item: Record<string, unknown>,
  id: string,
  timestamp: number | null
): NativeChatMessage | null {
  const scriptTool = isCodexScriptItemId(id) && SCRIPT_ITEM_TYPES.has(String(item.type))
  if (item.type !== 'Plan' && !scriptTool) {
    return null
  }
  const source = codexRolloutItem(item)
  const body = source && codexItemBody(source)
  const row = body && itemBlocks({ itemId: id, revision: 1, sequence: 1, observedAt: 0, body })
  if (!row) {
    return null
  }
  // Only a landed FileChange supplies explicit success on a stateless Diff in Codex transcripts.
  const result = row.blocks[1]
  if (body?.kind === 'diff' && result?.type === 'tool-result') {
    result.isError = false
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
