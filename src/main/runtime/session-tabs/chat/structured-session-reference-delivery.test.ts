import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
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
})
