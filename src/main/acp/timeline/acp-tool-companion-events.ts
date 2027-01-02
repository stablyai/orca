import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { acpCompanionDiffKey } from '#shared/native-chat/tools/native-chat-companion-diff'
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { boundedPatch } from '../../native-chat/agent-session-timeline/provider-timeline-bounded-patch'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { resourceText } from '../acp-dialects/acp-update-normalization-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'

/** One patch per file: its row holds one body, so every later change to it joins as more hunks. */
function diffPatches(
  blocks: NonNullable<ToolCallUpdate['content']>,
  dialect: AcpDialect
): Map<string, string> {
  const patches = new Map<string, string>()
  for (const block of blocks) {
    if (block.type === 'diff') {
      const oldText = block.oldText ?? (dialect.diffNullOldTextIsNewFile ? null : '')
      const patch = boundedPatch(block.path, oldText, block.newText)
      const earlier = patches.get(block.path)
      const hunks = patch.search(/^@@ /m)
      if (earlier === undefined) {
        patches.set(block.path, patch)
      } else if (hunks !== -1) {
        patches.set(block.path, earlier + patch.slice(hunks))
      }
    }
  }
  return patches
}

/** The diffs, terminals and other blocks a call carries beside its own row. */
export function toolCompanionEvents(
  update: ToolCallUpdate,
  body: AgentJournalToolCallItem,
  dialect: AcpDialect,
  join: ProviderTimelineJoin,
  keepsOpenText: boolean
): ProviderTimelineEvent[] {
  const blocks = update.content ?? []
  const diffCount = blocks.filter((content) => content.type === 'diff').length
  const diffRepeatsCall = diffCount > 0 && dialect.diffRepeatsCall?.(body, diffCount)
  const patches = diffRepeatsCall ? undefined : diffPatches(blocks, dialect)
  const events: ProviderTimelineEvent[] = []
  for (const content of blocks) {
    if (content.type === 'diff') {
      const patch = patches?.get(content.path)
      if (patch === undefined) {
        continue
      }
      patches?.delete(content.path)
      events.push({
        type: 'item.update',
        item: acpCompanionDiffKey(update.toolCallId, content.path),
        body: {
          kind: 'diff',
          path: content.path,
          patch: journalPayload(patch)
        },
        join,
        ...(keepsOpenText ? { keepsOpenText } : {})
      })
    } else if (
      content.type === 'terminal' ||
      (content.content.type !== 'text' &&
        content.content.type !== 'image' &&
        resourceText(content.content) === undefined)
    ) {
      events.push({
        type: 'provider.frame',
        frameKind: `tool-content:${content.type}`,
        payload: content,
        join,
        ...(keepsOpenText ? { keepsOpenText } : {})
      })
    }
  }
  return events
}
