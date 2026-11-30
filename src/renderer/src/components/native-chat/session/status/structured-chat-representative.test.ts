import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { tabBucketDraft } from '@/store/record-transitions/keyed-record-transitions'
import { readTabMapChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { stageProjectionTopology } from '@/store/slices/agent-status/projection/agent-status-projection-topology'
import { AgentStatusProjectionState } from '@/store/slices/agent-status/projection/agent-status-projection-state'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createStructuredSessionMembership } from './structured-agent-session-status-membership'
import {
  structuredTabsShowingConversation,
  type StructuredTab
} from './structured-agent-session-tabs'

// #52360: host frames now carry addressed changes; an update to only B's view of a conversation
// must keep A, the first listed view, as its representative, exactly as a full resync does.
function chat(id: string, worktreeId: string, label: string): StructuredTab {
  const tab = makeStructuredChatTab({ id, worktreeId, entityId: 'session-1', label })
  if (!isStructuredTab(tab)) {
    throw new Error('fixture is not a chat tab')
  }
  return tab
}

const paneKey = chatPaneKey('session-1')
const a = chat('chat-a', 'wt-a', 'Claude')
const b = chat('chat-b', 'wt-b', 'Claude')
const before: Record<string, Tab[]> = { 'wt-a': [a], 'wt-b': [b] }
const renamedB = chat('chat-b', 'wt-b', 'Renamed')

function addressedUpdateOfB(): Record<string, Tab[]> {
  const draft = tabBucketDraft(before)
  draft.set('wt-b', [renamedB])
  return draft.finish()
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('keeps the unchanged first view as representative when an addressed frame touches only B', () => {
  const after = addressedUpdateOfB()
  expect(readTabMapChanges(after, before)?.kind).toBe('addressed')

  useAppStore.setState({ unifiedTabsByWorktree: before })
  const beforeState = useAppStore.getState()
  useAppStore.setState({ unifiedTabsByWorktree: after })
  const afterState = useAppStore.getState()

  const fullResync = stageProjectionTopology(new AgentStatusProjectionState(), afterState, [], [])
  expect(fullResync.represented.get(paneKey)?.id).toBe('chat-a')

  const projection = new AgentStatusProjectionState()
  projection.inputs = beforeState
  projection.represented.set(paneKey, a)
  const addressed = stageProjectionTopology(projection, afterState, [], [])
  expect(addressed.represented.get(paneKey)?.id).toBe('chat-a')

  const membership = createStructuredSessionMembership()
  const place = (tab: StructuredTab, key: string) => {
    membership.place(tab, key, null, null)
  }
  membership.reconcileTabs([a, b], null, place)
  expect(membership.members.get(paneKey)?.tab.id).toBe('chat-a')
  const changes = readTabMapChanges(after, before)
  if (changes?.kind !== 'addressed') {
    throw new Error('expected addressed changes')
  }
  membership.reconcileTabs([renamedB], changes.tabIds, place, (key) =>
    structuredTabsShowingConversation(after, key)
  )
  expect(membership.members.get(paneKey)?.tab.id).toBe('chat-a')
})
