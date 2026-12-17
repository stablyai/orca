import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

const REPO = { id: 'repo1', path: '/repo1', displayName: 'Repo 1', badgeColor: '', addedAt: 0 }
const WORKTREE = `${REPO.id}::${REPO.path}`
const SESSION = 'sess-mobile-reference'

function createRuntime() {
  const repo = { ...REPO }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshot routing reads only the repo lookup methods seeded here.
  return new OrcaRuntimeService({
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getRepos: () => [repo]
  } as never)
}

function seedSnapshot(runtime: OrcaRuntimeService) {
  const snapshot: RuntimeMobileSessionTabsSnapshot = {
    worktree: WORKTREE,
    publicationEpoch: 'structured:test',
    snapshotVersion: 1,
    activeGroupId: 'group',
    activeTabId: `agent-session:${SESSION}`,
    activeTabType: 'agent-session',
    tabGroups: [
      {
        id: 'group',
        activeTabId: `agent-session:${SESSION}`,
        tabOrder: [`agent-session:${SESSION}`]
      }
    ],
    tabs: [
      {
        type: 'agent-session',
        id: `agent-session:${SESSION}`,
        title: 'Chat',
        sessionId: SESSION,
        agent: 'codex',
        isActive: true,
        tabReference: { unifiedTabId: 'removed-slot', kind: 'chat', orcaSessionId: SESSION },
        tabReferenceSource: 'layout'
      }
    ]
  }
  runtime.storeMobileSessionSnapshot(WORKTREE, snapshot)
}

afterEach(() => setStructuredAgentSessionHost(null))

describe('mobile reference recovery delivery', () => {
  it('delivers a reference-only repair to an actual mobile subscriber', async () => {
    const previousHost = getStructuredAgentSessionHost()
    const host = {
      getSessionTabId: () => null,
      isSessionTabVisible: () => true,
      deps: {
        store: {
          getConversation: () => ({
            location: { executionHostId: 'local', workspaceId: WORKTREE },
            provider: 'codex'
          })
        },
        logger: { warn: vi.fn() }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: visible-session collection reads only the visibility, conversation and logger seams seeded here.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    const runtime = createRuntime()
    seedSnapshot(runtime)
    const frames: RuntimeMobileSessionTabsSnapshot[] = []
    const unsubscribe = runtime.onMobileSessionTabsChanged(
      (frame) => frames.push(frame),
      'phone-1',
      'mobile',
      { scope: 'agent-sessions', list: 'host' }
    )
    try {
      runtime.projectVisibleStructuredAgentSessionTabs([SESSION])
      expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.snapshotVersion).toBe(2)
      await vi.waitFor(() => expect(frames).toHaveLength(1))
      expect(frames[0]?.tabs[0]?.tabReference).toBeUndefined()
    } finally {
      unsubscribe()
      setStructuredAgentSessionHost(previousHost)
    }
  })

  it('drops stale reopened tab references on identity replacement until the new slot is proven', async () => {
    const slotA = 'agent-chat-tab-v1-one'
    const slotB = 'agent-chat-tab-v1-two'
    const makeLayout = (slotIds: string[]): WorkspaceLayout => ({
      worktreeId: WORKTREE,
      tabs: slotIds.map((id) => ({
        id,
        kind: 'agent-session' as const,
        entityId: SESSION,
        agentSessionAgent: 'codex' as const,
        createdAt: 0,
        customTitle: null,
        color: null
      })),
      groups: [{ id: 'group', tabOrder: slotIds }]
    })
    const staleSnapshot = (): RuntimeMobileSessionTabsSnapshot => ({
      worktree: WORKTREE,
      publicationEpoch: 'structured:stale',
      snapshotVersion: 1,
      activeGroupId: 'group',
      activeTabId: slotA,
      activeTabType: 'agent-session',
      tabGroups: [{ id: 'group', activeTabId: slotA, tabOrder: [slotA] }],
      tabs: [
        {
          type: 'agent-session',
          id: slotA,
          title: 'Chat',
          sessionId: SESSION,
          agent: 'codex',
          isActive: true,
          tabReference: { unifiedTabId: slotA, kind: 'chat', orcaSessionId: SESSION },
          tabReferenceSource: 'admission'
        }
      ]
    })
    const previousHost = getStructuredAgentSessionHost()
    const host = {
      getSessionTabId: () => slotB,
      isSessionTabVisible: () => true,
      deps: {
        store: {
          getConversation: () => ({
            location: { executionHostId: 'local', workspaceId: WORKTREE },
            provider: 'codex'
          })
        },
        logger: { warn: vi.fn() }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reconciliation and visible-session collection read only the seeded host seams.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    const runtime = createRuntime()
    let currentLayout: WorkspaceLayout = makeLayout([slotA])
    runtime.mainLayoutWorkspace = () => currentLayout
    const frames: RuntimeMobileSessionTabsSnapshot[] = []
    const unsubscribe = runtime.onMobileSessionTabsChanged(
      (frame) => frames.push(frame),
      'phone-1',
      'mobile',
      { scope: 'agent-sessions', list: 'host' }
    )
    try {
      // 1) Lagging layout (only A): storing stale A snapshot replaces row with B and strips A's reference on frame 1.
      const stored = runtime.storeMobileSessionSnapshot(WORKTREE, staleSnapshot())
      expect(stored.tabs[0]).toMatchObject({ id: slotB })
      expect(stored.tabs[0]?.tabReference).toBeUndefined()
      expect(stored.tabs[0]?.tabReferenceSource).toBeUndefined()
      runtime.notifyMobileSessionTabsChanged(WORKTREE)
      await vi.waitFor(() => expect(frames).toHaveLength(1))
      expect(frames[0]?.tabs[0]?.id).toBe(slotB)
      expect(frames[0]?.tabs[0]?.tabReference).toBeUndefined()
      expect(frames[0]?.tabs[0]?.tabReferenceSource).toBeUndefined()

      // Recovery while layout still only contains A must keep B hidden (never borrow A).
      runtime.projectVisibleStructuredAgentSessionTabs([SESSION])
      expect(
        runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference
      ).toBeUndefined()

      // 2) Once layout includes both A and B, recovery restores B's reference and delivers it.
      currentLayout = makeLayout([slotA, slotB])
      runtime.projectVisibleStructuredAgentSessionTabs([SESSION])
      await vi.waitFor(() => expect(frames).toHaveLength(2))
      expect(frames[1]?.tabs[0]?.tabReference).toEqual({
        unifiedTabId: slotB,
        kind: 'chat',
        orcaSessionId: SESSION
      })

      // 3) Existing valid admission reference on B survives a later stale snapshot (even if B precedes A in existing tabs).
      runtime.mobileSessionTabsByWorktree.set(WORKTREE, {
        ...staleSnapshot(),
        snapshotVersion: 10,
        activeTabId: slotB,
        tabGroups: [{ id: 'group', activeTabId: slotB, tabOrder: [slotB, slotA] }],
        tabs: [
          {
            type: 'agent-session',
            id: slotB,
            title: 'Chat B',
            sessionId: SESSION,
            agent: 'codex',
            isActive: true,
            tabReference: { unifiedTabId: slotB, kind: 'chat', orcaSessionId: SESSION },
            tabReferenceSource: 'admission'
          },
          ...staleSnapshot().tabs.map((tab) => ({ ...tab, isActive: false }))
        ]
      })
      const kept = runtime.storeMobileSessionSnapshot(WORKTREE, staleSnapshot())
      expect(kept.tabs[0]).toMatchObject({
        id: slotB,
        tabReference: { unifiedTabId: slotB, kind: 'chat', orcaSessionId: SESSION },
        tabReferenceSource: 'admission'
      })

      // 4) Existing B row carrying a mismatched reference (pointing to A) is stripped.
      runtime.mobileSessionTabsByWorktree.set(WORKTREE, {
        ...staleSnapshot(),
        snapshotVersion: 11,
        activeTabId: slotB,
        tabGroups: [{ id: 'group', activeTabId: slotB, tabOrder: [slotB] }],
        tabs: [
          {
            type: 'agent-session',
            id: slotB,
            title: 'Chat B',
            sessionId: SESSION,
            agent: 'codex',
            isActive: true,
            tabReference: { unifiedTabId: slotA, kind: 'chat', orcaSessionId: SESSION },
            tabReferenceSource: 'admission'
          }
        ]
      })
      const stripped = runtime.storeMobileSessionSnapshot(WORKTREE, staleSnapshot())
      expect(stripped.tabs[0]?.id).toBe(slotB)
      expect(stripped.tabs[0]?.tabReference).toBeUndefined()
      expect(stripped.tabs[0]?.tabReferenceSource).toBeUndefined()
    } finally {
      unsubscribe()
      setStructuredAgentSessionHost(previousHost)
    }
  })
})
