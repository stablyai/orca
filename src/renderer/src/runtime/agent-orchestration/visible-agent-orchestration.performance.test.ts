import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import {
  AcceptedAgentStatuses,
  acceptedAgentStatuses
} from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  selectVisibleAgentOrchestration,
  visibleOrchestrationWorkForTest
} from './visible-agent-orchestration'
import { selectWorktreeAgentOrchestrationIndex } from './worktree-agent-orchestration-index'

// Perf contract: one workspace's chat tab write re-encoded every live chat's pane ID (364k encodes in
// 40 s at 2,634 chats, all thrashing a 2,048-entry memo). It must read only that workspace's chats
// and hash no session ID that already had a row, at N and at 10N chats.

function chatTab(
  worktreeId: string,
  sessionId: string,
  title = 'chat',
  executionHostId: ExecutionHostId = 'local'
): Tab {
  return makeStructuredChatTab({
    id: `slot-${sessionId}`,
    entityId: sessionId,
    groupId: `group-${worktreeId}`,
    worktreeId,
    agentSessionAgent: 'claude',
    executionHostId,
    label: title,
    createdAt: 0
  })
}

function statusEntry(paneKey: string, patch: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'working',
    prompt: 'run',
    updatedAt: 1_000,
    stateStartedAt: 1_000,
    paneKey,
    stateHistory: [],
    ...patch
  }
}

function commitStatusReplace(
  statuses: AcceptedAgentStatuses,
  replacements: Iterable<readonly [string, AgentStatusEntry | null]>
): AcceptedAgentStatuses {
  const next = statuses.replace(replacements)
  next.prepare()()
  return next
}

function stateWith(
  unifiedTabsByWorktree: AppState['unifiedTabsByWorktree'],
  overrides: Partial<AppState> = {}
): AppState {
  return { ...useAppStore.getState(), unifiedTabsByWorktree, ...overrides }
}

function workForOneRetitle(chatCount: number): { encodes: number; visits: number } {
  const source: AppState['unifiedTabsByWorktree'] = {}
  for (let index = 0; index < chatCount; index += 1) {
    source[`wt-${index}`] = [chatTab(`wt-${index}`, `session-${chatCount}-${index}`)]
  }
  selectVisibleAgentOrchestration(stateWith(source))
  const before = visibleOrchestrationWorkForTest()
  const next = replaceTabBuckets(source, [
    ['wt-0', [chatTab('wt-0', `session-${chatCount}-0`, 'renamed')]]
  ])
  selectVisibleAgentOrchestration(stateWith(next))
  const after = visibleOrchestrationWorkForTest()
  return {
    encodes: after.paneKeyEncodes - before.paneKeyEncodes,
    visits: after.visits - before.visits
  }
}

it('re-reads only the changed workspace and re-encodes no live chat, at N and 10N', () => {
  for (const chatCount of [2_600, 26_000]) {
    const work = workForOneRetitle(chatCount)
    expect(work.encodes).toBe(0)
    expect(work.visits).toBeLessThanOrEqual(2)
  }
})

it('skips orchestration and worktree index rescans on status-only ticks, at N and 10N', () => {
  for (const rowCount of [400, 4_000]) {
    const runtime: Record<string, AgentStatusOrchestrationContext> = Object.fromEntries([])
    const initialRows: [string, AgentStatusEntry][] = []
    for (let index = 0; index < rowCount; index += 1) {
      const paneKey = `tab-${rowCount}-${index}:leaf`
      runtime[paneKey] = { taskId: `task-${index}`, dispatchId: `dispatch-${index}` }
      initialRows.push([paneKey, statusEntry(paneKey, { worktreeId: `wt-${index % 50}` })])
    }
    const parentTab = chatTab('wt-0', `parent-${rowCount}`)
    const tabs: AppState['unifiedTabsByWorktree'] = {
      'wt-0': [
        parentTab,
        makeUnifiedTab({ id: 'term-0', groupId: 'group-wt-0', worktreeId: 'wt-0', label: 'zsh' })
      ]
    }
    const statuses = acceptedAgentStatuses(initialRows)
    const base = stateWith(tabs, {
      agentStatusByPaneKey: statuses,
      runtimeAgentOrchestrationByPaneKey: runtime
    })
    const prevVisible = selectVisibleAgentOrchestration(base)
    const prevIndex = selectWorktreeAgentOrchestrationIndex(base)

    const tickPaneKey = `tab-${rowCount}-0:leaf`
    const nextStatuses = commitStatusReplace(statuses, [
      [
        tickPaneKey,
        statusEntry(tickPaneKey, {
          worktreeId: 'wt-0',
          updatedAt: 2_000,
          toolName: 'Read',
          lastAssistantMessage: 'streaming'
        })
      ]
    ])
    const getSpy = vi.spyOn(AcceptedAgentStatuses.prototype, 'get')
    try {
      const before = visibleOrchestrationWorkForTest()
      const nextState = stateWith(tabs, {
        agentStatusByPaneKey: nextStatuses,
        runtimeAgentOrchestrationByPaneKey: runtime
      })
      const nextVisible = selectVisibleAgentOrchestration(nextState)
      const nextIndex = selectWorktreeAgentOrchestrationIndex(nextState)
      const after = visibleOrchestrationWorkForTest()

      expect(nextVisible).toBe(prevVisible)
      expect(nextIndex).toBe(prevIndex)
      expect(after.visits - before.visits).toBe(0)
      expect(getSpy).toHaveBeenCalledTimes(0)

      const renamedTerminal = makeUnifiedTab({
        id: 'term-0',
        groupId: 'group-wt-0',
        worktreeId: 'wt-0',
        label: 'zsh (running)'
      })
      const retitledTabs = replaceTabBuckets(tabs, [['wt-0', [parentTab, renamedTerminal]]])
      const indexAfterTerminalEdit = selectWorktreeAgentOrchestrationIndex(
        stateWith(retitledTabs, {
          agentStatusByPaneKey: nextStatuses,
          runtimeAgentOrchestrationByPaneKey: runtime
        })
      )
      expect(indexAfterTerminalEdit).toBe(prevIndex)
      expect(getSpy).toHaveBeenCalledTimes(0)
    } finally {
      getSpy.mockRestore()
    }
  }
})

it('updates visible orchestration and worktree index when lineage or worktreeId changes', () => {
  const parentPaneKey = chatPaneKey('parent-lineage-session')
  const embeddedPaneKey = chatPaneKey('embedded-lineage-session')
  const tabs: AppState['unifiedTabsByWorktree'] = {
    'wt-parent': [
      chatTab('wt-parent', 'parent-lineage-session', 'parent', 'local'),
      chatTab('wt-parent', 'embedded-lineage-session', 'worker', 'runtime:remote-1')
    ]
  }
  const workerPaneKey = 'worker-pane:leaf'
  const otherPaneKey = 'other-pane:leaf'
  const runtime: Record<string, AgentStatusOrchestrationContext> = {
    [workerPaneKey]: { taskId: 't-worker', dispatchId: 'd-worker' }
  }
  const forStatuses = (live: AcceptedAgentStatuses): AppState =>
    stateWith(tabs, { agentStatusByPaneKey: live, runtimeAgentOrchestrationByPaneKey: runtime })

  let statuses = acceptedAgentStatuses([
    [workerPaneKey, statusEntry(workerPaneKey, { worktreeId: 'wt-a' })],
    [otherPaneKey, statusEntry(otherPaneKey, { worktreeId: 'wt-other' })],
    [embeddedPaneKey, statusEntry(embeddedPaneKey, { worktreeId: 'wt-parent' })]
  ])

  const initialIndex = selectWorktreeAgentOrchestrationIndex(forStatuses(statuses))
  expect(initialIndex.get('wt-a')?.[workerPaneKey]).toEqual(runtime[workerPaneKey])
  expect(initialIndex.get('wt-b')).toBeUndefined()

  statuses = commitStatusReplace(statuses, [
    [workerPaneKey, statusEntry(workerPaneKey, { worktreeId: 'wt-b', updatedAt: 2_000 })]
  ])
  const getSpy = vi.spyOn(AcceptedAgentStatuses.prototype, 'get')
  let movedIndex: ReturnType<typeof selectWorktreeAgentOrchestrationIndex>
  try {
    movedIndex = selectWorktreeAgentOrchestrationIndex(forStatuses(statuses))
    expect(getSpy).toHaveBeenCalledTimes(1)
  } finally {
    getSpy.mockRestore()
  }
  expect(movedIndex.get('wt-a')).toBeUndefined()
  expect(movedIndex.get('wt-b')?.[workerPaneKey]).toEqual(runtime[workerPaneKey])

  statuses = commitStatusReplace(statuses, [
    [otherPaneKey, statusEntry(otherPaneKey, { worktreeId: 'wt-other-2', updatedAt: 3_000 })]
  ])
  const afterUnrelatedMove = selectWorktreeAgentOrchestrationIndex(forStatuses(statuses))
  expect(afterUnrelatedMove).toBe(movedIndex)

  statuses = commitStatusReplace(statuses, [
    [
      embeddedPaneKey,
      statusEntry(embeddedPaneKey, {
        worktreeId: 'wt-parent',
        updatedAt: 4_000,
        orchestration: { taskId: 't-emb', dispatchId: 'd-emb', parentPaneKey }
      })
    ]
  ])
  const visibleWithEmbedded = selectVisibleAgentOrchestration(forStatuses(statuses))
  const expectedParent = `runtime:remote-1\0${parentPaneKey}`
  expect(visibleWithEmbedded[embeddedPaneKey]?.parentPaneKey).toBe(expectedParent)

  statuses = commitStatusReplace(statuses, [
    [embeddedPaneKey, statusEntry(embeddedPaneKey, { worktreeId: 'wt-parent', updatedAt: 5_000 })]
  ])
  const visibleWithoutEmbedded = selectVisibleAgentOrchestration(forStatuses(statuses))
  expect(visibleWithoutEmbedded[embeddedPaneKey]).toBeUndefined()

  const draft = statuses.replace([
    [workerPaneKey, statusEntry(workerPaneKey, { worktreeId: 'wt-draft', updatedAt: 6_000 })]
  ])
  const draftIndex = selectWorktreeAgentOrchestrationIndex(forStatuses(draft))
  expect(draftIndex.get('wt-draft')?.[workerPaneKey]).toEqual(runtime[workerPaneKey])

  const captured = statuses.capture()
  const capturedIndex = selectWorktreeAgentOrchestrationIndex(forStatuses(captured))
  expect(capturedIndex.get('wt-b')?.[workerPaneKey]).toEqual(runtime[workerPaneKey])
})

it('updates embedded fallback parent when selected workspace host changes', () => {
  const parentPaneKey = chatPaneKey('owner-fallback-parent')
  const orphanPaneKey = 'orphan-embedded:leaf'
  const tabs: AppState['unifiedTabsByWorktree'] = {
    'wt-owner': [chatTab('wt-owner', 'owner-fallback-parent', 'parent', 'local')]
  }
  const orchestration: AgentStatusOrchestrationContext = {
    taskId: 't-owner',
    dispatchId: 'd-owner',
    parentPaneKey
  }
  let statuses = acceptedAgentStatuses([
    [orphanPaneKey, statusEntry(orphanPaneKey, { worktreeId: 'wt-owner', orchestration })]
  ])

  const localVisible = selectVisibleAgentOrchestration(
    stateWith(tabs, {
      agentStatusByPaneKey: statuses,
      activeWorktreeId: 'wt-owner',
      activeWorkspaceExecutionHostId: 'local'
    })
  )
  expect(localVisible[orphanPaneKey]).toBeUndefined()

  statuses = commitStatusReplace(statuses, [
    [
      orphanPaneKey,
      statusEntry(orphanPaneKey, {
        worktreeId: 'wt-owner',
        updatedAt: 2_000,
        toolName: 'Read',
        orchestration
      })
    ]
  ])
  const remoteVisible = selectVisibleAgentOrchestration(
    stateWith(tabs, {
      agentStatusByPaneKey: statuses,
      activeWorktreeId: 'wt-owner',
      activeWorkspaceExecutionHostId: 'runtime:remote-2'
    })
  )
  const expectedParent = `runtime:remote-2\0${parentPaneKey}`
  expect(remoteVisible[orphanPaneKey]?.parentPaneKey).toBe(expectedParent)

  statuses = commitStatusReplace(statuses, [
    [
      orphanPaneKey,
      statusEntry(orphanPaneKey, {
        worktreeId: 'wt-owner',
        updatedAt: 3_000,
        toolName: 'Edit',
        orchestration
      })
    ]
  ])
  const before = visibleOrchestrationWorkForTest()
  const stableVisible = selectVisibleAgentOrchestration(
    stateWith(tabs, {
      agentStatusByPaneKey: statuses,
      activeWorktreeId: 'wt-owner',
      activeWorkspaceExecutionHostId: 'runtime:remote-2'
    })
  )
  const after = visibleOrchestrationWorkForTest()
  expect(stableVisible).toBe(remoteVisible)
  expect(after.visits - before.visits).toBe(0)

  const plainMap = new Map<string, AgentStatusEntry>([
    [orphanPaneKey, statusEntry(orphanPaneKey, { worktreeId: 'wt-owner', orchestration })]
  ])
  const plainVisible = selectVisibleAgentOrchestration({
    ...stateWith(tabs, {
      activeWorktreeId: 'wt-owner',
      activeWorkspaceExecutionHostId: 'runtime:remote-2'
    }),
    agentStatusByPaneKey: plainMap
  })
  expect(plainVisible[orphanPaneKey]?.parentPaneKey).toBe(expectedParent)
})
