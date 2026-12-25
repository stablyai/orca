import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { tabBucketDraft } from '@/store/record-transitions/keyed-record-transitions'
import { readTabMapChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { stageProjectionTopology } from '@/store/slices/agent-status/projection/agent-status-projection-topology'
import { AgentStatusProjectionState } from '@/store/slices/agent-status/projection/agent-status-projection-state'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createStructuredSessionMembership } from './structured-agent-session-status-membership'
import { markHostMirrorPatchFullResync } from '@/runtime/web-session-tabs-sync/snapshots/scoped-patch-annotation'
import {
  getStructuredAgentSessionTabs,
  getStructuredAgentSessionTabsInWorkspace,
  structuredTabsShowingConversation,
  type StructuredTab
} from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'

// #52360: host frames keep addressed provenance for most records, but readers of both tab maps rely
// on full-resync semantics (STA-20004). When a host frame changes or closes only B's view of a
// conversation, A (the first listed view) must stay its representative and nothing may retire.
// Legacy chat tab ids repeat across workspaces, so both id shapes are covered.
function chat(id: string, worktreeId: string, label: string): StructuredTab {
  const tab = makeStructuredChatTab({ id, worktreeId, entityId: 'session-1', label })
  if (!isStructuredTab(tab)) {
    throw new Error('fixture is not a chat tab')
  }
  return tab
}

const paneKey = chatPaneKey('session-1')

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([
  { ids: ['chat-a', 'chat-b'], change: 'rename' },
  { ids: ['chat-a', 'chat-b'], change: 'close' },
  {
    ids: ['structured-agent-session-session-1', 'structured-agent-session-session-1'],
    change: 'rename'
  },
  {
    ids: ['structured-agent-session-session-1', 'structured-agent-session-session-1'],
    change: 'close'
  }
])('a host frame that does $change on only B keeps A ($ids)', ({ ids, change }) => {
  const a = chat(ids[0], 'wt-a', 'Claude')
  const b = chat(ids[1], 'wt-b', 'Claude')
  const before: Record<string, Tab[]> = { 'wt-a': [a], 'wt-b': [b] }
  const draft = tabBucketDraft(before)
  const renamedB = chat(ids[1], 'wt-b', 'Renamed')
  draft.set('wt-b', change === 'rename' ? [renamedB] : [])
  const after = draft.finish()
  markHostMirrorPatchFullResync({ unifiedTabsByWorktree: before }, { unifiedTabsByWorktree: after })
  const changes = readTabMapChanges(after, before)

  useAppStore.setState({ unifiedTabsByWorktree: before })
  const beforeState = useAppStore.getState()
  useAppStore.setState({ unifiedTabsByWorktree: after })
  const afterState = useAppStore.getState()

  const fullResync = stageProjectionTopology(new AgentStatusProjectionState(), afterState, [], [])
  expect(fullResync.represented.get(paneKey)).toBe(a)
  const projection = new AgentStatusProjectionState()
  projection.inputs = beforeState
  projection.represented.set(paneKey, a)
  expect(stageProjectionTopology(projection, afterState, [], []).represented.get(paneKey)).toBe(a)

  const membership = createStructuredSessionMembership()
  const place = (tab: StructuredTab, key: string) => {
    membership.place(tab, key, null, null)
  }
  membership.reconcileTabs([a, b], null, place)
  expect(membership.members.get(paneKey)?.tab).toBe(a)
  // Mirrors the status bridge: addressed changes reconcile only changed workspaces' tabs.
  const retired =
    changes?.kind === 'addressed'
      ? membership.reconcileTabs(
          [...changes.workspaceIds].flatMap((id) => [
            ...getStructuredAgentSessionTabsInWorkspace(after, id)
          ]),
          changes.tabIds,
          place,
          (key) => structuredTabsShowingConversation(after, key)
        )
      : membership.reconcileTabs(getStructuredAgentSessionTabs(after), null, place)
  expect(retired).toEqual([])
  expect(membership.members.get(paneKey)?.tab).toBe(a)
})

it('a host frame that retitles only A keeps a repeated terminal id owned by B, as a full resync does', () => {
  const before = {
    'wt-a': [makeTab({ id: 'term-x', worktreeId: 'wt-a', title: 'Shell' })],
    'wt-b': [makeTab({ id: 'term-x', worktreeId: 'wt-b', title: 'Shell' })]
  }
  const draft = tabBucketDraft(before)
  draft.set('wt-a', [makeTab({ id: 'term-x', worktreeId: 'wt-a', title: 'Claude working' })])
  const after = draft.finish()
  markHostMirrorPatchFullResync({ tabsByWorktree: before }, { tabsByWorktree: after })

  useAppStore.setState({ tabsByWorktree: before })
  const beforeState = useAppStore.getState()
  useAppStore.setState({ tabsByWorktree: after })
  const afterState = useAppStore.getState()

  const fullResync = stageProjectionTopology(new AgentStatusProjectionState(), afterState, [], [])
  expect(fullResync.nextTabOwners.get('term-x')).toBe('wt-b')
  const projection = new AgentStatusProjectionState()
  projection.inputs = beforeState
  expect(stageProjectionTopology(projection, afterState, [], []).nextTabOwners.get('term-x')).toBe(
    'wt-b'
  )
})
