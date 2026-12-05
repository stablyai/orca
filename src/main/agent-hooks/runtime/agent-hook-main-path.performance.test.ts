// Perf contract for item 1273 (trim agent hook path on main).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installHookStatusSessionTabsRepublish } from './hook-status-session-tabs-republish'
import type { AgentHookStatusRowMutation } from '../server/server-types'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { WorkerAutoReleaseActivity } from '../../runtime/orchestration/terminal-authority/release/worker-auto-release-activity'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { createPluginAgentStatusForwarder } from '../../plugins/runtime/plugin-runtime-binding'
import type { PluginRuntimeDelegate } from '../../plugins/workers/host-api/plugin-host-service-bindings'

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

function stubPluginRuntimeDelegate(
  listTerminals: PluginRuntimeDelegate['listTerminals']
): PluginRuntimeDelegate {
  return {
    resolveActiveWorktreeContext: async () => null,
    listTerminals,
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    listAgentStatuses: () => [],
    listAgentTaskTitles: () => new Map()
  }
}

describe('agent hook main-path perf contracts', () => {
  it('resolves getStatusTabList once for same-identity mutations and skips chatTabPerson outside shared Homes while still owing snapshot versions', async () => {
    let emitMutation: ((mutation: AgentHookStatusRowMutation) => void) | undefined
    const getStatusTabListCalls: string[] = []

    const runtime = new OrcaRuntimeService()
    const sessionId = 'chat-perf-1'
    const workspaceId = 'repo-1::/tmp/wt-perf-1'
    const paneKey = chatPaneKey(sessionId)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test installs a minimal host stub supplying only the store lookup and tab id lookup used by session-tab reconciliation.
    setStructuredAgentSessionHost({
      getSessionTabId: () => null,
      deps: {
        store: {
          getConversation: (id: string) =>
            id === sessionId ? { id, location: { workspaceId }, provider: 'claude' } : undefined
        }
      }
    } as unknown as StructuredAgentSessionHost)

    await runtime.syncWindowGraph(0, {
      tabs: [],
      leaves: [],
      mobileSessionTabs: [
        {
          worktree: workspaceId,
          publicationEpoch: 'epoch-1',
          snapshotVersion: 1,
          activeGroupId: 'group-1',
          activeTabId: `agent-session:${sessionId}`,
          activeTabType: 'agent-session',
          tabGroups: [
            {
              id: 'group-1',
              activeTabId: `agent-session:${sessionId}`,
              tabOrder: [`agent-session:${sessionId}`]
            }
          ],
          tabs: [
            {
              type: 'agent-session',
              id: `agent-session:${sessionId}`,
              title: 'Chat',
              sessionId,
              agent: 'claude',
              isActive: true
            }
          ]
        }
      ]
    })

    const beforeSnapshot = (await runtime.listAllMobileSessionTabs()).find(
      (snap) => snap.worktree === workspaceId
    )
    const versionBefore = beforeSnapshot?.snapshotVersion ?? 0
    expect(versionBefore).toBe(1)

    const chatTabPersonSpy = vi.spyOn(runtime, 'chatTabPerson')
    const origGetStatusTabList = runtime.getStatusTabList.bind(runtime)
    const getStatusTabListSpy = vi
      .spyOn(runtime, 'getStatusTabList')
      .mockImplementation((identity) => {
        getStatusTabListCalls.push(identity.paneKey)
        return origGetStatusTabList(identity)
      })

    const uninstall = installHookStatusSessionTabsRepublish(
      {
        subscribeStatusRowMutations: (listener) => {
          emitMutation = listener
          return () => {
            emitMutation = undefined
          }
        },
        subscribeStatusFreshness: () => () => {}
      },
      () => runtime
    )

    try {
      emitMutation?.({
        before: { paneKey, worktreeId: workspaceId },
        after: { paneKey, worktreeId: workspaceId }
      })

      // Same-identity mutation resolves getStatusTabList once, not twice.
      expect(getStatusTabListCalls).toEqual([paneKey])
      // Outside a shared agent Home, chatTabPerson (and its two SQLite queries) is skipped.
      expect(chatTabPersonSpy).toHaveBeenCalledTimes(0)

      // Even with no listener attached, the workspace snapshot owes a version bump so a later reader updates.
      const afterSnapshot = (await runtime.listAllMobileSessionTabs()).find(
        (snap) => snap.worktree === workspaceId
      )
      expect(afterSnapshot?.snapshotVersion).toBe(versionBefore + 1)
    } finally {
      uninstall()
      getStatusTabListSpy.mockRestore()
      chatTabPersonSpy.mockRestore()
    }
  })

  it('runs zero SQLite queries for non-worker pane and chat transitions after initial armed-pane load', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const activity = new WorkerAutoReleaseActivity(() => db)
      // Initial check primes the empty armed set with one query.
      activity.observePane({
        kind: 'moved',
        paneKey: 'tab-prime:11111111-1111-4111-8111-111111111111',
        workspace: { worktreeId: 'wt-1', sshHostId: null },
        from: 'done',
        to: 'working',
        at: 1_000,
        transition: null
      })

      const prepareSpy = vi.spyOn(db.db, 'prepare')
      try {
        for (let i = 0; i < 50; i++) {
          activity.observePane({
            kind: 'moved',
            paneKey: `tab-${i}:11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
            workspace: { worktreeId: 'wt-1', sshHostId: null },
            from: 'done',
            to: 'working',
            at: 1_000 + i,
            transition: null
          })
          activity.observeChat({ sessionId: `chat-${i}`, status: 'working' })
        }
        expect(prepareSpy).toHaveBeenCalledTimes(0)
      } finally {
        prepareSpy.mockRestore()
      }
    } finally {
      db.close()
    }
  })

  it('performs zero terminal listings or event emissions when no plugin wants agent.status.changed', async () => {
    const listTerminals = vi.fn(async () => ({ terminals: [] }))
    const emitEvent = vi.fn()
    const forward = createPluginAgentStatusForwarder(stubPluginRuntimeDelegate(listTerminals), {
      wantsEvent: () => false,
      emitEvent
    })

    for (let i = 0; i < 20; i++) {
      forward({
        workspaceId: 'wt-1',
        paneKey: `tab-${i}:11111111-1111-4111-8111-111111111111`,
        state: 'working',
        receivedAt: 1_000 + i
      })
    }
    await Promise.resolve()
    expect(listTerminals).toHaveBeenCalledTimes(0)
    expect(emitEvent).toHaveBeenCalledTimes(0)
  })
})
