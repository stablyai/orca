import { expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { itemBlocks } from '../../../shared/agent-session/view/structured-agent-session-item-blocks'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import {
  NATIVE_CHAT_TOOL_RUN_SENTENCE_ENGLISH,
  nativeChatToolRunSentence
} from '../../../shared/native-chat/tools/native-chat-tool-run-sentence'
import { nativeChatTurnDiffs } from '../../../shared/native-chat/tools/native-chat-turn-diffs'
import { boundedFrameItem } from '../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { agentJournalItemForWire } from '../../native-chat/agent-session-wire/publication/history/agent-session-item-wire-form'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import {
  ProviderTimelineRows,
  providerKey
} from '../../native-chat/agent-session-timeline/provider-timeline-rows'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { COPILOT_ACP_DIALECT } from '../acp-dialects/copilot-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

// An ACP edit's completion can repeat each file as a diff item, a Diff row beside the call's row.
// Rows carry their real journal keys, which is how a reader pairs the two.
const rows = new ProviderTimelineRows({
  scheme: createLegacyProviderTimelineIdentityScheme({ agent: 'antigravity', sessionId: 'orca' }),
  generation: 'g',
  namespace: 'provider-session'
})

type Wire = (item: AgentJournalRenderItem) => AgentJournalRenderItem
const desktop: Wire = (item) => agentJournalItemForWire(item).item
const mobile: Wire = (item) => boundedFrameItem(agentJournalItemForWire(item)).item

function turn(dialect: AcpDialect, updates: object[], wire: Wire) {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect })
  lane.openPrompt('p', 1)
  const bodies = new Map<string, AgentJournalItemBody>()
  for (const update of updates) {
    for (const event of lane.notification('session/update', { sessionId: 's', update }, 2)) {
      if ('item' in event && 'body' in event) {
        bodies.set(event.item, event.body)
      }
    }
  }
  const messages = [...bodies].flatMap(([key, body]): NativeChatMessage[] => {
    const itemId = rows.item('item', providerKey(key), null).itemId
    const row = itemBlocks(wire({ itemId, body, revision: 1, sequence: 1, observedAt: 1 }))
    return row
      ? [{ id: itemId, role: row.role, blocks: row.blocks, timestamp: 1, source: 'transcript' }]
      : []
  })
  return {
    sentence: nativeChatToolRunSentence(
      messages.flatMap((message) => message.blocks),
      {},
      NATIVE_CHAT_TOOL_RUN_SENTENCE_ENGLISH
    ),
    files: nativeChatTurnDiffs(
      messages,
      messages.map(() => 't')
    )
      .get('t')
      ?.files.map((file) => [file.path, file.added, file.removed])
  }
}

function agyEdit(id: string, path: string) {
  return [
    {
      sessionUpdate: 'tool_call',
      toolCallId: id,
      title: 'edit_file',
      kind: 'edit',
      status: 'pending',
      rawInput: { TargetFile: path, TargetContent: 'a\n', ReplacementContent: 'b\n' }
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: id,
      status: 'completed',
      content: [{ type: 'diff', path, oldText: 'a\n', newText: 'b\n' }]
    }
  ]
}

it('counts each agy edit once though its completion repeats the file as a diff', () => {
  // A long path's key keeps only a digested head, which still leads with the call id.
  const deep = `/Users/张三/${'文档/'.repeat(30)}MEMORY.md`
  for (const wire of [desktop, mobile]) {
    expect(
      turn(ANTIGRAVITY_ACP_DIALECT, [...agyEdit('e1', '/r/SOUL.md'), ...agyEdit('e2', deep)], wire)
    ).toEqual({
      sentence: 'Edited 2 files',
      files: [
        ['/r/SOUL.md', 1, 1],
        [deep, 1, 1]
      ]
    })
  }
})

it("counts an apply_patch file once beside its kept diffs, keeping a bare delete's lines", () => {
  const updates = [
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      title: 'apply_patch',
      kind: 'other',
      status: 'pending',
      rawInput:
        '*** Begin Patch\n*** Delete File: /r/gone.md\n*** Add File: /r/new.md\n+n\n*** End Patch\n'
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: [
        { type: 'diff', path: '/r/gone.md', oldText: 'a\nb', newText: '' },
        { type: 'diff', path: '/r/new.md', oldText: '', newText: 'n' }
      ],
      rawOutput: { content: 'Done' }
    }
  ]
  for (const wire of [desktop, mobile]) {
    expect(turn(COPILOT_ACP_DIALECT, updates, wire)).toEqual({
      sentence: 'Edited 1 file',
      files: [
        ['/r/gone.md', 0, 2],
        ['/r/new.md', 1, 0]
      ]
    })
  }
})
