import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  buildRuntimeWorktreeSummaryPathIndex,
  createRuntimeWorktreePsSummaryLookup
} from '../../workspaces/process-listing/runtime-worktree-summary-paths'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { createSessionTabsCensusBuffer } from '../../rpc/methods/session-tabs/session-tabs-inventory-census-buffer'
import { projectStructuredSessionTab } from './structured-session-tab-publication'
import { structuredConversationTabNamer } from './structured-conversation-tab-namer'
import { structuredChatDisplayName } from '../../../../shared/agent-session/view/structured-chat-row-name'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

const NFD_DIR = 'ア\u30d5\u309aリ'
const NFC_DIR = 'ア\u30d7リ'
const NFC_WORKTREE = `repo-1::/v/${NFC_DIR}/task`
const NFD_WORKTREE = `repo-1::/v/${NFD_DIR}/task`
const LEAF = '11111111-1111-4111-8111-111111111111'
const TERMINAL_TAB = `tab::${LEAF}`
const SESSION_ID = 'sess-claude-1'

function rendererSnapshot(worktree: string): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree,
    publicationEpoch: 'renderer-1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: TERMINAL_TAB,
    activeTabType: 'terminal',
    tabs: [
      {
        type: 'terminal',
        id: TERMINAL_TAB,
        parentTabId: 'tab',
        leafId: LEAF,
        ptyId: 'pty-1',
        title: 'zsh',
        isActive: true
      }
    ]
  }
}

function publishRendererGraph(runtime: OrcaRuntimeService, worktree: string): void {
  runtime.syncWindowGraph(1, {
    tabs: [
      {
        tabId: 'tab',
        worktreeId: worktree,
        title: 'zsh',
        activeLeafId: LEAF,
        layout: null
      }
    ],
    leaves: [
      {
        tabId: 'tab',
        worktreeId: worktree,
        leafId: LEAF,
        paneRuntimeId: 1,
        ptyId: 'pty-1',
        paneTitle: 'zsh'
      }
    ],
    mobileSessionTabs: [rendererSnapshot(worktree)]
  })
}

function createRuntime(
  connectionId?: string,
  initialPersistedSelections: PersistedMobileClientTabSelections = {},
  onPersistSelections?: (state: PersistedMobileClientTabSelections) => void
): OrcaRuntimeService {
  const repo = {
    id: 'repo-1',
    path: `/v/${NFC_DIR}`,
    displayName: NFC_DIR,
    badgeColor: '',
    addedAt: 0,
    ...(connectionId ? { connectionId } : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only repo lookup and mobile selection persistence methods are read by session-tab snapshot alias routing.
  const runtime = new OrcaRuntimeService({
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getRepos: () => [repo],
    getMobileClientTabSelections: () => initialPersistedSelections,
    setMobileClientTabSelections: (next: PersistedMobileClientTabSelections) =>
      onPersistSelections?.(next)
  } as never)
  runtime.attachWindow(1)
  return runtime
}

describe('structured session snapshot worktree alias unification', () => {
  const realPlatform = process.platform
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  })

  it('keeps NFD and NFC worktrees as separate snapshots on linux, where they are different directories', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const projectNfdChat = (runtime: OrcaRuntimeService): void =>
      projectStructuredSessionTab(
        runtime,
        { workspaceId: NFD_WORKTREE, sessionId: SESSION_ID, agent: 'claude', activate: false },
        () => {}
      )
    const publishedFirst = createRuntime()
    publishRendererGraph(publishedFirst, NFC_WORKTREE)
    projectNfdChat(publishedFirst)
    const restoredFirst = createRuntime()
    projectNfdChat(restoredFirst)
    publishRendererGraph(restoredFirst, NFC_WORKTREE)

    for (const runtime of [publishedFirst, restoredFirst]) {
      const tabTypes = (id: string) =>
        runtime.mobileSessionTabsByWorktree.get(id)?.tabs.map((tab) => tab.type)
      expect(tabTypes(NFC_WORKTREE)).toEqual(['terminal'])
      expect(tabTypes(NFD_WORKTREE)).toEqual(['agent-session'])
    }
  })

  it('merges a projected chat tab into the existing NFC renderer snapshot instead of splitting by NFD spelling', async () => {
    const runtime = createRuntime()
    publishRendererGraph(runtime, NFC_WORKTREE)

    projectStructuredSessionTab(
      runtime,
      {
        workspaceId: NFD_WORKTREE,
        sessionId: SESSION_ID,
        agent: 'claude',
        activate: false
      },
      () => {}
    )

    expect([...runtime.mobileSessionTabsByWorktree.keys()]).toEqual([NFC_WORKTREE])

    const byNfc = await runtime.listMobileSessionTabs(`id:${NFC_WORKTREE}`)
    const byNfd = await runtime.listMobileSessionTabs(`id:${NFD_WORKTREE}`)
    expect(byNfc.worktree).toBe(NFC_WORKTREE)
    expect(byNfd.worktree).toBe(NFC_WORKTREE)
    expect(byNfc.tabs.map((tab) => tab.type)).toEqual(['terminal', 'agent-session'])
    expect(byNfd.tabs.map((tab) => tab.type)).toEqual(['terminal', 'agent-session'])

    const reopened = await runtime.reopenMobileSessionTabForClient(
      NFD_WORKTREE,
      SESSION_ID,
      'phone-1'
    )
    expect(reopened).toBe(true)
  })

  it('absorbs a startup-restored NFD chat snapshot when the renderer publishes the NFC spelling and emits canonical before alias removal', async () => {
    const runtime = createRuntime()

    projectStructuredSessionTab(
      runtime,
      {
        workspaceId: NFD_WORKTREE,
        sessionId: SESSION_ID,
        agent: 'claude',
        activate: false
      },
      () => {}
    )
    expect([...runtime.mobileSessionTabsByWorktree.keys()]).toEqual([NFD_WORKTREE])

    const wireEvents: { kind: string; worktree: string; delivery?: string }[] = []
    const unsubChanged = runtime.onMobileSessionTabsChanged(
      (frame, _seq, delivery) => {
        const isRemoved = 'removed' in frame && frame.removed === true
        wireEvents.push({
          kind: isRemoved ? 'removed' : 'changed',
          worktree: frame.worktree,
          ...(delivery ? { delivery } : {})
        })
      },
      undefined,
      undefined,
      { scope: 'agent-sessions' }
    )
    try {
      publishRendererGraph(runtime, NFC_WORKTREE)
      await vi.waitFor(() => {
        expect(wireEvents).toEqual([
          { kind: 'changed', worktree: NFC_WORKTREE, delivery: 'reconciliation' },
          { kind: 'removed', worktree: NFD_WORKTREE }
        ])
      })
    } finally {
      unsubChanged()
    }

    const censusBuffer = createSessionTabsCensusBuffer()
    const canonicalClientFrame = {
      worktree: NFC_WORKTREE,
      publicationEpoch: 'renderer-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: `agent-session:${SESSION_ID}`,
      activeTabType: 'agent-session' as const,
      tabs: [
        {
          type: 'agent-session' as const,
          id: `agent-session:${SESSION_ID}`,
          sessionId: SESSION_ID,
          agent: 'claude' as const,
          title: 'Claude',
          isActive: true
        }
      ]
    }
    censusBuffer.add(canonicalClientFrame, 11, 1, 'reconciliation')
    censusBuffer.add(
      {
        worktree: NFD_WORKTREE,
        publicationEpoch: 'removed:1',
        snapshotVersion: 0,
        removed: true,
        activeGroupId: null,
        activeTabId: null,
        activeTabType: null,
        tabs: []
      },
      12
    )
    censusBuffer.add({ ...canonicalClientFrame, snapshotVersion: 2 }, 13, 1)
    expect(
      censusBuffer.takeSortedAfter(10).map((entry) => ({
        worktree: entry.snapshot.worktree,
        seq: entry.changeSequence,
        delivery: entry.delivery
      }))
    ).toEqual([
      { worktree: NFC_WORKTREE, seq: 11, delivery: 'reconciliation' },
      { worktree: NFD_WORKTREE, seq: 12, delivery: undefined },
      { worktree: NFC_WORKTREE, seq: 13, delivery: undefined }
    ])

    expect([...runtime.mobileSessionTabsByWorktree.keys()]).toEqual([NFC_WORKTREE])
    const listed = await runtime.listMobileSessionTabs(`id:${NFC_WORKTREE}`)
    expect(listed.tabs.map((tab) => tab.type)).toEqual(['agent-session', 'terminal'])
    const byNfd = await runtime.listMobileSessionTabs(`id:${NFD_WORKTREE}`)
    expect(byNfd.worktree).toBe(NFC_WORKTREE)
    expect(byNfd.tabs.map((tab) => tab.type)).toEqual(['agent-session', 'terminal'])
  })

  it('migrates phone tab selections across alias absorption instead of clearing them when retiring the alias', async () => {
    let persisted: PersistedMobileClientTabSelections = {
      'phone-canonical': {
        [NFC_WORKTREE]: {
          activeTabId: TERMINAL_TAB,
          activeGroupId: null,
          activeTabIdByGroupId: {}
        }
      }
    }
    const runtime = createRuntime(undefined, persisted, (next) => {
      persisted = next
    })
    const secondSessionId = 'sess-claude-2'
    const secondChatTabId = `agent-session:${secondSessionId}`

    projectStructuredSessionTab(
      runtime,
      { workspaceId: NFD_WORKTREE, sessionId: SESSION_ID, agent: 'claude', activate: false },
      () => {}
    )
    projectStructuredSessionTab(
      runtime,
      { workspaceId: NFD_WORKTREE, sessionId: secondSessionId, agent: 'claude', activate: false },
      () => {}
    )

    // phone-alias explicitly selects the second chat tab while only the NFD alias exists.
    await runtime.activateMobileSessionTab(`id:${NFD_WORKTREE}`, secondChatTabId, undefined, {
      navigation: 'caller',
      clientNavigationId: 'phone-alias',
      person: 'owner'
    })
    // phone-canonical views the NFD alias without picking, while holding a persisted NFC pick.
    await runtime.listMobileSessionTabs(`id:${NFD_WORKTREE}`, 'phone-canonical')

    const phoneFrames: { worktree: string; activeTabId: string | null; removed?: boolean }[] = []
    const unsub = runtime.onMobileSessionTabsChanged(
      (frame) => {
        phoneFrames.push({
          worktree: frame.worktree,
          activeTabId: frame.activeTabId,
          ...('removed' in frame && frame.removed === true ? { removed: true } : {})
        })
      },
      'phone-alias',
      'mobile'
    )
    try {
      publishRendererGraph(runtime, NFC_WORKTREE)
      await vi.waitFor(() => {
        expect(phoneFrames).toEqual([
          { worktree: NFC_WORKTREE, activeTabId: secondChatTabId },
          { worktree: NFD_WORKTREE, activeTabId: null, removed: true }
        ])
      })
    } finally {
      unsub()
    }

    const afterAlias = await runtime.listMobileSessionTabs(`id:${NFC_WORKTREE}`, 'phone-alias')
    expect(afterAlias.activeTabId).toBe(secondChatTabId)

    const afterCanonical = await runtime.listMobileSessionTabs(
      `id:${NFC_WORKTREE}`,
      'phone-canonical'
    )
    expect(afterCanonical.activeTabId).toBe(TERMINAL_TAB)

    expect(persisted['phone-alias']?.[NFD_WORKTREE]).toBeUndefined()
    expect(persisted['phone-alias']?.[NFC_WORKTREE]?.activeTabId).toBe(secondChatTabId)
    expect(persisted['phone-canonical']?.[NFC_WORKTREE]?.activeTabId).toBe(TERMINAL_TAB)
  })

  it('never merges a local structured chat tab into an SSH workspace snapshot with an equivalent path', () => {
    const runtime = createRuntime('ssh-box')
    publishRendererGraph(runtime, NFC_WORKTREE)

    projectStructuredSessionTab(
      runtime,
      {
        workspaceId: NFD_WORKTREE,
        sessionId: SESSION_ID,
        agent: 'claude',
        activate: false
      },
      () => {}
    )

    expect([...runtime.mobileSessionTabsByWorktree.keys()].sort()).toEqual(
      [NFC_WORKTREE, NFD_WORKTREE].sort()
    )
    expect(runtime.mobileSessionTabsByWorktree.get(NFC_WORKTREE)?.tabs.map((t) => t.type)).toEqual([
      'terminal'
    ])
    expect(runtime.mobileSessionTabsByWorktree.get(NFD_WORKTREE)?.tabs.map((t) => t.type)).toEqual([
      'agent-session'
    ])
  })

  it('matches NFD worktree.ps agent rows onto NFC summaries on darwin but keeps linux byte-exact', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: summary path indexing reads only worktreeId, repoId, path, hostId, and workspaceKind.
    const summary = {
      worktreeId: NFC_WORKTREE,
      repoId: 'repo-1',
      path: `/v/${NFC_DIR}/task`,
      hostId: 'local',
      workspaceKind: 'git-worktree'
    } as unknown as RuntimeWorktreePsSummary
    const summaries = new Map([[summary.worktreeId, summary]])

    const darwinLookup = createRuntimeWorktreePsSummaryLookup(
      summaries,
      buildRuntimeWorktreeSummaryPathIndex(summaries, new Map([['repo-1', 'darwin']]))
    )
    expect(darwinLookup(NFD_WORKTREE, 'local')).toBe(summary)

    const linuxLookup = createRuntimeWorktreePsSummaryLookup(
      summaries,
      buildRuntimeWorktreeSummaryPathIndex(summaries, new Map([['repo-1', 'linux']]))
    )
    expect(linuxLookup(NFD_WORKTREE, 'local')).toBeNull()
  })

  it('canonicalizes Windows main and folder-workspace path aliases against local repo paths when no snapshot exists', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const repos = [
      { id: 'repo-win', path: 'C:/Users/dev/app', displayName: 'app', badgeColor: '', addedAt: 0 },
      {
        id: 'repo-wsl',
        path: '//wsl.localhost/Ubuntu/home/u/app',
        displayName: 'wsl',
        badgeColor: '',
        addedAt: 0
      },
      {
        id: 'repo-ssh',
        path: 'C:/Users/dev/remote',
        displayName: 'remote',
        badgeColor: '',
        addedAt: 0,
        connectionId: 'ssh-box'
      }
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only repo lookup methods are read by snapshot alias resolution.
    const runtime = new OrcaRuntimeService({
      getRepo: (id: string) => repos.find((repo) => repo.id === id),
      getRepos: () => repos
    } as never)
    const folderInstance = '11111111-1111-4111-8111-111111111111'
    for (const [workspaceId, sessionId, agent] of [
      ['repo-win::c:\\Users\\dev\\app', 'sess-win-1', 'antigravity'],
      [`repo-win::C:\\Users\\dev\\app::workspace:${folderInstance}`, 'sess-folder-1', 'claude'],
      ['repo-wsl::\\\\wsl.localhost\\Ubuntu\\home\\u\\app', 'sess-wsl-1', 'codex'],
      ['repo-ssh::C:\\Users\\dev\\remote', 'sess-ssh-1', 'codex']
    ] as const) {
      projectStructuredSessionTab(
        runtime,
        { workspaceId, sessionId, agent, activate: false },
        () => {}
      )
    }
    expect([...runtime.mobileSessionTabsByWorktree.keys()].sort()).toEqual([
      'repo-ssh::C:\\Users\\dev\\remote',
      'repo-win::C:/Users/dev/app',
      `repo-win::C:/Users/dev/app::workspace:${folderInstance}`,
      // As Git in the distro lists it; the saved `//…` would be a second list for the chat.
      'repo-wsl::\\\\wsl.localhost\\Ubuntu\\home\\u\\app'
    ])
  })

  it('projects crash-recovered visible chats once without stealing focus or reopening closed/background chats', async () => {
    setRuntimeDesktopSurface({
      showNotification: () => false,
      hasWindow: (id) => id === 1,
      hasLiveRenderer: (id) => id === 1,
      sendToWindow: () => false,
      requestRenderer: () => Promise.reject(new Error('unused'))
    })
    const previousHost = getStructuredAgentSessionHost()
    const runtime = createRuntime()
    publishRendererGraph(runtime, NFC_WORKTREE)
    const visible = new Set(['sess-visible'])
    const hostStub = {
      isSessionTabVisible: (id: string) => visible.has(id),
      getSessionTabId: () => null,
      deps: {
        store: {
          getConversation: (id: string) => ({
            provider: id === 'sess-bg' ? 'claude' : 'antigravity',
            location: { workspaceId: NFC_WORKTREE, executionHostId: 'local' }
          }),
          listConversations: () => [],
          getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [...visible] })
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection only reads tab visibility, tab id, and conversation location/provider.
    setStructuredAgentSessionHost(hostStub as never)
    try {
      const delivered: { tabs: string[]; delivery: string | undefined }[] = []
      const unsubscribe = runtime.onMobileSessionTabsChanged(
        (frame, _seq, delivery) => {
          if (frame.worktree === NFC_WORKTREE) {
            delivered.push({ tabs: frame.tabs.map((tab) => tab.id), delivery })
          }
        },
        undefined,
        undefined,
        { scope: 'agent-sessions' }
      )
      try {
        runtime.projectVisibleStructuredAgentSessionTabs(['sess-visible', 'sess-closed', 'sess-bg'])
        await vi.waitFor(() => {
          expect(delivered).toEqual([
            { tabs: [TERMINAL_TAB, 'agent-session:sess-visible'], delivery: undefined }
          ])
        })
        const versionAfterInsert =
          runtime.mobileSessionTabsByWorktree.get(NFC_WORKTREE)?.snapshotVersion
        runtime.projectVisibleStructuredAgentSessionTabs(['sess-visible'])
        await vi.waitFor(() => expect(delivered).toHaveLength(2))
        expect(delivered[1]?.delivery).toBe('reconciliation')
        const snapshot = runtime.mobileSessionTabsByWorktree.get(NFC_WORKTREE)
        expect(snapshot?.snapshotVersion).toBe((versionAfterInsert ?? 0) + 1)
        expect(snapshot?.tabs.map((tab) => tab.id)).toEqual([
          TERMINAL_TAB,
          'agent-session:sess-visible'
        ])
        expect(snapshot?.activeTabId).toBe(TERMINAL_TAB)
      } finally {
        unsubscribe()
      }
    } finally {
      setRuntimeDesktopSurface(null)
      setStructuredAgentSessionHost(previousHost)
    }
  })

  it('lets a host user rename outrank a retained desktop customLabel alias while keeping pre-migration precedence for auto names', () => {
    expect(structuredChatDisplayName('Old Alias', 'Phone Name', 'Claude', 'user')).toBe(
      'Phone Name'
    )
    expect(structuredChatDisplayName('Old Alias', 'Auto Name', 'Claude', undefined)).toBe(
      'Old Alias'
    )

    const previousHost = getStructuredAgentSessionHost()
    let record: {
      sessionId: string
      provider: string
      location: { workspaceId: string; executionHostId: string }
      conversationName?: string
      conversationNameSource?: 'user'
    } = {
      sessionId: SESSION_ID,
      provider: 'claude',
      location: { workspaceId: NFC_WORKTREE, executionHostId: 'local' },
      conversationName: 'Auto Name'
    }
    const store = {
      getConversation: (id: string) => (id === SESSION_ID ? record : undefined),
      getRecord: (id: string) => (id === SESSION_ID ? record : undefined)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structuredConversationTabNamer reads only store.getConversation and store.getRecord.
    setStructuredAgentSessionHost({ deps: { store } } as never)
    try {
      const savedTabs = () => [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structuredConversationTabNamer reads only contentType, entityId, and customLabel.
        {
          id: `agent-session:${SESSION_ID}`,
          contentType: 'agent-session' as const,
          entityId: SESSION_ID,
          customLabel: 'Old Alias'
        } as never
      ]
      // Before user rename, the retained desktop alias still outranks Orca's auto-generated name.
      expect(structuredConversationTabNamer(NFC_WORKTREE, savedTabs)(SESSION_ID)).toBe('Old Alias')
      // After a phone/host user rename, the host name wins even while the legacy alias remains on disk.
      record = {
        ...record,
        conversationName: 'Phone Name',
        conversationNameSource: 'user'
      }
      expect(structuredConversationTabNamer(NFC_WORKTREE, savedTabs)(SESSION_ID)).toBe('Phone Name')
    } finally {
      setStructuredAgentSessionHost(previousHost)
    }
  })
})
