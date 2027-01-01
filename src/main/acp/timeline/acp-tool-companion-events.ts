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
  const events: ProviderTimelineEvent[] = []
  for (const content of blocks) {
    if (content.type === 'diff') {
      if (diffRepeatsCall) {
        continue
      }
      const oldText = content.oldText ?? (dialect.diffNullOldTextIsNewFile ? null : '')
      events.push({
        type: 'item.update',
        item: acpCompanionDiffKey(update.toolCallId, content.path),
        body: {
          kind: 'diff',
          path: content.path,
          patch: journalPayload(boundedPatch(content.path, oldText, content.newText))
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
