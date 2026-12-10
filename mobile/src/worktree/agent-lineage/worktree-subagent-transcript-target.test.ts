import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../src/shared/native-chat/native-chat-types'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { mobileNativeChatChildRowGroups } from '../../session/native-chat/transcript/projection/mobile-native-chat-subagent-scope'
import { worktreeAgentChildRows } from './worktree-agent-child-rows'
import { resolveWorktreeSubagentTranscriptTarget } from './worktree-subagent-transcript-target'

const MINTED_ROW_ID = '5f0c2a8e-0d1b-4f43-9a6e-2b7f6f0c9d11'
const PROVIDER_ID = 'toolu_task_7Hq2'

function parent(overrides: Partial<RuntimeWorktreeAgentRow>): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'tab-1:1',
    parentPaneKey: null,
    state: 'working',
    agentType: 'claude',
    prompt: '',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1_000,
    updatedAt: 2_000,
    subagentObservation: 'live',
    ...overrides
  } as RuntimeWorktreeAgentRow
}

// Wire shape as the host catalog sends it, decoded by the worktree list's own reader.
const modernChildren = [
  {
    id: MINTED_ROW_ID,
    providerId: PROVIDER_ID,
    kind: 'agent',
    state: 'working',
    membership: 'live',
    firstObservedAt: 1_000,
    observedAt: 2_000,
    stoppable: false,
    invocation: { invocationId: PROVIDER_ID, generation: 0 }
  }
]

function journalMessage(id: string, agentId?: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text: id }],
    timestamp: 2_000,
    source: 'transcript',
    ...(agentId !== undefined ? { agentId, producerKind: 'agent' as const } : {})
  } as NativeChatMessage
}

describe('resolveWorktreeSubagentTranscriptTarget', () => {
  it('opens the journal group the provider stamped, not the minted row id', () => {
    const row = parent({ children: modernChildren as RuntimeWorktreeAgentRow['children'] })
    const [child] = worktreeAgentChildRows(row, true)
    expect(child.id).toBe(MINTED_ROW_ID)

    const groups = mobileNativeChatChildRowGroups([
      journalMessage('root'),
      journalMessage('child-1', PROVIDER_ID),
      journalMessage('child-2', PROVIDER_ID)
    ])
    const target = resolveWorktreeSubagentTranscriptTarget(child, row)

    expect(target).toBe('toolu_task_7Hq2')
    expect(groups.get(target!)?.map((message) => message.id)).toEqual(['child-1', 'child-2'])
  })

  it('opens only the parent for legacy subagents and unproven providers', () => {
    const legacy = parent({
      subagents: [{ id: PROVIDER_ID, state: 'working', startedAt: 1_000 }]
    })
    const [legacyChild] = worktreeAgentChildRows(legacy, true)
    expect(legacyChild.providerId).toBe(PROVIDER_ID)
    expect(resolveWorktreeSubagentTranscriptTarget(legacyChild, legacy)).toBeNull()

    const unproven = parent({
      agentType: 'pi',
      children: modernChildren as RuntimeWorktreeAgentRow['children']
    })
    const [unprovenChild] = worktreeAgentChildRows(unproven, true)
    expect(resolveWorktreeSubagentTranscriptTarget(unprovenChild, unproven)).toBeNull()
  })
})
