// Perf contract: cold start on main-owned layout previously reloaded
// the full workspace layout (including saveWorkspaceLayout + diffStoredSession) once per chat tab
// in agent-session-tab-layout.ts and once per workspace in TerminalSurfaceIndex.sessionTabsOf,
// blocking main for 307-317 s at ~1,900 workspaces (chats x workspaces). Startup chat restore,
// sessionTabsOf, and unwatched readPartition must load the whole partition once, run zero
// diffStoredSession reports, and slice/partially reload only touched workspaces on writes.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type * as LoadModule from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type * as ReportModule from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { createChatTabLayoutQueue } from '../../session-tabs/chat/agent-session-tab-layout-queue'
import type { ChatTabChange } from '../../session-tabs/chat/agent-session-tab-layout'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

const counts = vi.hoisted(() => ({
  fullLoads: 0,
  partialLoads: 0,
  maxSliceWorkspaces: 0,
  diffReports: 0
}))

vi.mock(
  '../../../../shared/workspace-layout/persistence/workspace-layout-load',
  async (importOriginal) => {
    const actual = await importOriginal<typeof LoadModule>()
    return {
      ...actual,
      loadWorkspaceLayoutParts: (...args: Parameters<typeof actual.loadWorkspaceLayoutParts>) => {
        const workspaceCount = actual.workspaceKeys(args[1]).length
        if (workspaceCount >= 100) {
          counts.fullLoads++
        } else {
          counts.partialLoads++
          counts.maxSliceWorkspaces = Math.max(counts.maxSliceWorkspaces, workspaceCount)
        }
        return actual.loadWorkspaceLayoutParts(...args)
      }
    }
  }
)

vi.mock(
  '../../../../shared/workspace-layout/persistence/workspace-layout-load-report',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ReportModule>()
    return {
      ...actual,
      diffStoredSession: (...args: Parameters<typeof actual.diffStoredSession>) => {
        counts.diffReports++
        return actual.diffStoredSession(...args)
      }
    }
  }
)

const WORKSPACES = 300
const CHATS = 150
const key = (n: number): string => `repo-1::/fleet/w${n}`
const leafId = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function fleetWithChats(): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeGroupIdByWorktree: {},
    activeTabIdByWorktree: {}
  }
  for (let n = 0; n < WORKSPACES; n++) {
    const worktreeId = key(n)
    const termId = `t${n}`
    const groupId = `g${n}`
    session.tabsByWorktree[worktreeId] = [
      {
        id: termId,
        ptyId: `pty-${n}`,
        worktreeId,
        title: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[termId] = {
      root: { type: 'leaf', leafId: leafId(n) },
      activeLeafId: leafId(n),
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafId(n)]: `pty-${n}` }
    }
    const tabOrder = [termId]
    const unified: Tab[] = [
      {
        id: termId,
        entityId: termId,
        groupId,
        worktreeId,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    if (n < CHATS) {
      const sessionId = `chat-${n}`
      const chatTabId = `agent-session:${sessionId}`
      tabOrder.push(chatTabId)
      unified.push({
        id: chatTabId,
        entityId: sessionId,
        groupId,
        worktreeId,
        contentType: 'agent-session',
        agentSessionAgent: 'codex',
        label: `Codex ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 1,
        createdAt: 2
      })
    }
    session.unifiedTabs![worktreeId] = unified
    session.tabGroups![worktreeId] = [
      { id: groupId, worktreeId, activeTabId: tabOrder[0]!, tabOrder }
    ]
    session.activeGroupIdByWorktree![worktreeId] = groupId
    session.activeTabIdByWorktree![worktreeId] = tabOrder[0]!
  }
  return session
}

describe('saved-partition-layout-cache startup scaling', () => {
  it('loads the whole partition once across chat restoration, sessionTabsOf, and unwatched readPartition, with zero diffStoredSession calls', async () => {
    let session = fleetWithChats()
    counts.fullLoads = 0
    counts.partialLoads = 0
    counts.maxSliceWorkspaces = 0
    counts.diffReports = 0

    const store = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getAllWorkspaceSessionPartitionIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerationVersion: () => 0,
      getHeldLayouts: () => undefined,
      onWorkspaceSessionWritten: () => () => {},
      onWorkspaceSessionOperationEnded: () => () => {}
    }
    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null,
      paneStartFact: () => null
    })

    // 50 unwatched readPartition calls (e.g. startup terminal reconnect before window attaches).
    for (let i = 0; i < 50; i++) {
      expect(stream.readPartition(LOCAL_EXECUTION_HOST_ID)?.layout.workspaces[key(i)]).toBeDefined()
    }

    // 150 already-saved chat tabs checked through the startup queue.
    const queue = createChatTabLayoutQueue({
      sessionOf: () => session,
      hostIdOf: () => LOCAL_EXECUTION_HOST_ID,
      cacheOwner: () => store,
      apply: async (command, run) => {
        if (run?.admit && !run.admit([session])) {
          return { ok: false, code: 'tab_not_found', frameSeq: 0 }
        }
        const applied = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
        if (applied.session) {
          session = applied.session
        }
        return applied.value.ok
          ? { ok: true, result: applied.value.result, frameSeq: 0 }
          : { ok: false, code: applied.value.code, frameSeq: 0 }
      }
    })
    await queue(
      Array.from({ length: CHATS }, (_, n) => ({
        worktreeId: key(n),
        change: {
          open: {
            sessionId: `chat-${n}`,
            agent: 'codex' as const,
            tabId: `agent-session:chat-${n}`
          }
        } satisfies ChatTabChange
      }))
    )

    // 150 sessionTabsOf lookups during restoreStructuredAgentSessionTabsOnce.
    const index = new TerminalSurfaceIndex({
      reads: () => stream,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      savedSession: () => session,
      cacheOwner: () => store,
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })
    for (let n = 0; n < CHATS; n++) {
      expect(index.sessionTabsOf(key(n))?.tabs.some((tab) => tab.type === 'agent-session')).toBe(
        true
      )
    }

    expect(counts.fullLoads).toBe(1)
    expect(counts.diffReports).toBe(0)

    // Opening 10 missing legacy chats and closing 5 retired chats must never trigger another whole-partition load.
    const writes: { worktreeId: string; change: ChatTabChange }[] = [
      ...Array.from({ length: 10 }, (_, i) => ({
        worktreeId: key(CHATS + i),
        change: {
          open: {
            sessionId: `missing-${i}`,
            agent: 'claude' as const,
            tabId: `agent-session:missing-${i}`
          }
        } satisfies ChatTabChange
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        worktreeId: key(i),
        change: { close: `chat-${i}`, tabId: `agent-session:chat-${i}` } satisfies ChatTabChange
      }))
    ]
    await queue(writes)

    expect(counts.fullLoads).toBe(1)
    expect(counts.diffReports).toBe(0)
    // Clean sliced commits project directly without reloading via loadWorkspaceLayoutParts.
    expect(counts.partialLoads).toBe(0)
    expect(counts.maxSliceWorkspaces).toBeLessThanOrEqual(2)
    expect(
      index.sessionTabsOf(key(CHATS))?.tabs.some((tab) => tab.id === 'agent-session:missing-0')
    ).toBe(true)
    expect(index.sessionTabsOf(key(0))?.tabs.some((tab) => tab.id === 'agent-session:chat-0')).toBe(
      false
    )
  })
})
