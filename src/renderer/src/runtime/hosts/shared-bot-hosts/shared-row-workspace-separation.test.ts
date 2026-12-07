// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { resolveWorkspaceAgent } from '../../../../../shared/bots/workspace-agent-resolution'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../../shared/workspace/identity/workspace-scope'
import { sharedFolderWorkspaceId } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import {
  pickFolderLineageRecord,
  resolveFolderLineageParents,
  type FolderLineageRow
} from '../../../../../shared/worktree/lineage/folder-lineage-parents'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { useAppStore } from '@/store'
import { publishBots, readBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { findBotForChatTab, isBotChatTab } from '@/components/bots/bot-workspace'
import { findBotHomeTab } from '@/components/tab-bar/model/pinned-home-tab'
import { hasPendingBotItemOpenRequest, openBotItem } from '@/components/bots/items/bot-item-open'
import { openBotChatTab } from '@/components/bots/bot-session-open'
import { readKeptBotHostList, retainKeptBotHostLists } from '@/lib/bot-host-kept-lists'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '@/lib/workspace/persistence/workspace-session-host-hydration'
import { normalizeSessionSliceForSharedHostSeparation } from '@/lib/workspace/persistence/shared-host-session-migration'
import { applyWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { isAgentSessionTabOfAnotherHost } from '@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'
import {
  clearRestoredFolderWorkspaceSessionOwners,
  mergeFetchedFolderWorkspaceCatalog
} from '@/store/folder-workspaces/folder-workspace-catalog'
import {
  agentHomeHostId,
  agentHomeOwnerHostId,
  installSharedBotHostCatalog
} from './shared-bot-host-catalog'

const SHARE_ID = 'share_team_1'
const SHARE_ENV = `shared-bot-${SHARE_ID}`
const SHARE_HOST = `runtime:${SHARE_ENV}` as const
const PAIRED_ENV = 'env-paired-server-1'
const PAIRED_HOST = `runtime:${PAIRED_ENV}` as const
const RAW_HOME_ID = '9f8e7d6c-aaaa-4bbb-8ccc-111122223333'
const SCOPED_HOME_ID = sharedFolderWorkspaceId(SHARE_ID, RAW_HOME_ID)
const PAIRED_KEY = folderWorkspaceKey(RAW_HOME_ID)
const SHARE_KEY = folderWorkspaceKey(SCOPED_HOME_ID)
const BOT_ID = 'bot-helper-1'

function makeBot(
  overrides: Omit<Partial<Bot>, 'hostId'> & {
    hostId: ExecutionHostId
    folderWorkspaceId: string
    chatSessionId: string
  }
): Bot {
  const { hostId, ...rest } = overrides
  return {
    id: BOT_ID,
    name: 'Release Helper',
    avatar: null,
    folder: '/srv/bots/release-helper',
    agent: 'claude',
    paused: false,
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    ...rest,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Bot catalog stamps runtime hostId on remote bots.
    hostId: hostId as Bot['hostId']
  }
}

function makeFolder(
  overrides: Partial<FolderWorkspace> & Pick<FolderWorkspace, 'id' | 'executionHostId'>
): FolderWorkspace {
  return {
    name: 'Release Helper',
    folderPath: '/srv/bots/release-helper',
    projectGroupId: 'group-bots',
    comment: '',
    linkedTask: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 1,
    lastActivityAt: 1,
    ...overrides
  }
}

function makeTabsSnapshot(
  overrides: Pick<
    RuntimeMobileSessionTabsResult,
    'worktree' | 'activeTabId' | 'activeTabType' | 'tabs'
  >
): RuntimeMobileSessionTabsResult {
  return {
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: null,
    ...overrides
  }
}

function emptySession(overrides: Partial<WorkspaceSessionState> = {}): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ...overrides
  }
}

let stopSharedCatalog: (() => void) | null = null
const remoteRpcCalls: { selector: string; method: string; params: unknown }[] = []

beforeEach(() => {
  remoteRpcCalls.length = 0
  localStorage.clear()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      sharedBotHosts: {
        onChanged: () => () => {},
        list: async () => ({
          sharing: true,
          hosts: [
            {
              shareId: SHARE_ID,
              environmentId: SHARE_ENV,
              botId: BOT_ID,
              botName: 'Release Helper',
              ownerName: 'Host Owner',
              link: 'live',
              accepting: false,
              holds: true,
              held: []
            }
          ],
          requests: []
        })
      },
      runtimeEnvironments: {
        call: async (args: { selector: string; method: string; params?: unknown }) => {
          remoteRpcCalls.push({ selector: args.selector, method: args.method, params: args.params })
          return { id: args.method, ok: true, result: {}, _meta: { runtimeId: 'rt-1' } }
        }
      }
    }
  })
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: null,
    activeWorkspaceKey: null,
    activeWorkspaceExecutionHostId: null,
    folderWorkspaces: [],
    unifiedTabsByWorktree: {},
    tabsByWorktree: {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    openFiles: [],
    runtimeEnvironments: [],
    runtimeEnvironmentCatalogSettled: true
  })
  setBotHostListing({ hosts: [], updateNeeded: [] })
})

afterEach(() => {
  stopSharedCatalog?.()
  stopSharedCatalog = null
  setBotHostListing({ hosts: [], updateNeeded: [] })
  retainKeptBotHostLists(new Map())
})

describe('paired + share workspace identity separation', () => {
  it('keeps tab strips, pinned Homes, hostless panels, routing, and item opens separate even with paired offline', async () => {
    stopSharedCatalog = installSharedBotHostCatalog()
    await Promise.resolve()

    const pairedBot = makeBot({
      hostId: PAIRED_HOST,
      folderWorkspaceId: RAW_HOME_ID,
      chatSessionId: 'sess-owner-home'
    })
    const shareBot = makeBot({
      hostId: SHARE_HOST,
      folderWorkspaceId: SCOPED_HOME_ID,
      chatSessionId: 'sess-teammate-home',
      shareViewer: {
        accountId: 'acct-teammate',
        ownerName: 'Host Owner',
        ownerHomeSessionId: 'sess-owner-home',
        teammates: []
      }
    })
    const pairedFolder = makeFolder({ id: RAW_HOME_ID, executionHostId: PAIRED_HOST })
    const shareFolder = makeFolder({ id: SCOPED_HOME_ID, executionHostId: SHARE_HOST })

    // Paired server is OFFLINE and ordered ahead of the live share host.
    setBotHostListing({
      hosts: [
        { hostId: PAIRED_HOST, state: 'offline' },
        { hostId: SHARE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([pairedBot], undefined, PAIRED_HOST)
    publishBots([shareBot], undefined, SHARE_HOST)
    useAppStore.setState({ folderWorkspaces: [pairedFolder, shareFolder] })

    useAppStore.setState((s) =>
      applyWebSessionTabsSnapshot(
        s,
        makeTabsSnapshot({
          worktree: PAIRED_KEY,
          activeTabId: 'host-owner-home',
          activeTabType: 'agent-session',
          tabs: [
            {
              id: 'host-owner-home',
              type: 'agent-session',
              sessionId: 'sess-owner-home',
              agent: 'claude',
              title: 'Home',
              isActive: true,
              isPinned: true
            },
            {
              id: 'host-owner-side',
              type: 'agent-session',
              sessionId: 'sess-owner-side',
              agent: 'claude',
              title: 'Owner Side',
              isActive: false
            }
          ]
        }),
        PAIRED_ENV
      )
    )
    useAppStore.setState((s) =>
      applyWebSessionTabsSnapshot(
        s,
        makeTabsSnapshot({
          worktree: SHARE_KEY,
          activeTabId: 'host-mate-home',
          activeTabType: 'agent-session',
          tabs: [
            {
              id: 'host-mate-home',
              type: 'agent-session',
              sessionId: 'sess-teammate-home',
              agent: 'claude',
              title: 'Teammate Home',
              isActive: true,
              isPinned: true
            },
            {
              id: 'host-mate-side',
              type: 'agent-session',
              sessionId: 'sess-teammate-side',
              agent: 'claude',
              title: 'Teammate Side',
              isActive: false
            }
          ]
        }),
        SHARE_ENV
      )
    )

    const state = useAppStore.getState()
    const pairedTabs = state.unifiedTabsByWorktree[PAIRED_KEY] ?? []
    const shareTabs = state.unifiedTabsByWorktree[SHARE_KEY] ?? []
    expect(pairedTabs.map((t) => t.entityId)).toEqual(['sess-owner-home', 'sess-owner-side'])
    expect(shareTabs.map((t) => t.entityId)).toEqual(['sess-teammate-home', 'sess-teammate-side'])

    // Each strip has exactly one Home tab and resolves to its own row's Bot.
    const bots = readBots()
    expect(pairedTabs.filter((t) => isBotChatTab(t, state))).toHaveLength(1)
    expect(shareTabs.filter((t) => isBotChatTab(t, state))).toHaveLength(1)
    expect(
      findBotHomeTab(pairedTabs, (hostId) =>
        findBotForChatTab(bots, PAIRED_KEY, hostId, () => false)
      )?.entityId
    ).toBe('sess-owner-home')
    expect(
      findBotHomeTab(shareTabs, (hostId) => findBotForChatTab(bots, SHARE_KEY, hostId, () => false))
        ?.entityId
    ).toBe('sess-teammate-home')

    expect(resolveWorkspaceAgent(bots, PAIRED_KEY)?.agent.hostId).toBe(PAIRED_HOST)
    expect(resolveWorkspaceAgent(bots, SHARE_KEY)?.agent.hostId).toBe(SHARE_HOST)

    // Sidebar highlight & item opens target only the share row while paired is offline.
    useAppStore.getState().setActiveWorktree(SHARE_KEY, SHARE_HOST)
    expect(
      getActiveSidebarWorkspaceId(
        useAppStore.getState().activeWorkspaceKey,
        useAppStore.getState().activeWorktreeId
      )
    ).toBe(SHARE_KEY)

    openBotItem(shareBot, 'item-42')
    expect(hasPendingBotItemOpenRequest(shareBot)).toBe(true)
    expect(hasPendingBotItemOpenRequest(pairedBot)).toBe(false)

    // Home routing: raw paired folder never falls back to the share host (even when share isn't listed yet).
    expect(agentHomeHostId(SHARE_KEY)).toBe(SHARE_HOST)
    expect(agentHomeOwnerHostId(SHARE_KEY, { rows: [pairedFolder, shareFolder] })).toBe(SHARE_HOST)
    expect(agentHomeHostId(PAIRED_KEY, { botId: BOT_ID })).toBeNull()
    expect(
      agentHomeOwnerHostId(PAIRED_KEY, { rows: [pairedFolder, shareFolder], botId: BOT_ID })
    ).toBe(PAIRED_HOST)
  })

  it('switches and focuses the existing tab instead of duplicating when opening the same session in both rows', async () => {
    const pairedBot = makeBot({
      hostId: PAIRED_HOST,
      folderWorkspaceId: RAW_HOME_ID,
      chatSessionId: 'sess-owner-home'
    })
    const shareBot = makeBot({
      hostId: SHARE_HOST,
      folderWorkspaceId: SCOPED_HOME_ID,
      chatSessionId: 'sess-teammate-home'
    })
    useAppStore.setState({
      folderWorkspaces: [
        makeFolder({ id: RAW_HOME_ID, executionHostId: PAIRED_HOST }),
        makeFolder({ id: SCOPED_HOME_ID, executionHostId: SHARE_HOST })
      ]
    })

    useAppStore.setState((s) =>
      applyWebSessionTabsSnapshot(
        s,
        makeTabsSnapshot({
          worktree: PAIRED_KEY,
          activeTabId: 'host-owner-home',
          activeTabType: 'agent-session',
          tabs: [
            {
              id: 'host-owner-home',
              type: 'agent-session',
              sessionId: 'sess-owner-home',
              agent: 'claude',
              title: 'Home',
              isActive: true
            }
          ]
        }),
        PAIRED_ENV
      )
    )
    useAppStore.setState((s) =>
      applyWebSessionTabsSnapshot(
        s,
        makeTabsSnapshot({
          worktree: SHARE_KEY,
          activeTabId: 'host-mate-home',
          activeTabType: 'agent-session',
          tabs: [
            {
              id: 'host-mate-home',
              type: 'agent-session',
              sessionId: 'sess-teammate-home',
              agent: 'claude',
              title: 'Teammate Home',
              isActive: true
            }
          ]
        }),
        SHARE_ENV
      )
    )

    // User is on the paired row and opens the teammate's Home chat (already open in the share row).
    useAppStore.getState().setActiveWorktree(PAIRED_KEY, PAIRED_HOST)
    const opened = await openBotChatTab(pairedBot, 'sess-teammate-home')
    expect(opened).toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(SHARE_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(SHARE_HOST)
    // No duplicate tab was created in the paired row and no host reveal RPC was sent.
    expect(
      (useAppStore.getState().unifiedTabsByWorktree[PAIRED_KEY] ?? []).some(
        (tab) => tab.entityId === 'sess-teammate-home'
      )
    ).toBe(false)
    expect(remoteRpcCalls).toEqual([])
    expect(shareBot.folderWorkspaceId).toBe(SCOPED_HOME_ID)
  })

  it('prefers inline row.workspaceLineage so both paired and share rows keep their folded workers', () => {
    const pairedHomeRow = {
      id: PAIRED_KEY,
      hostId: PAIRED_HOST,
      runtimeOwnerEnvironmentId: PAIRED_ENV,
      instanceId: RAW_HOME_ID,
      isArchived: false
    }
    const shareHomeRow = {
      id: SHARE_KEY,
      hostId: SHARE_HOST,
      runtimeOwnerEnvironmentId: SHARE_ENV,
      instanceId: SCOPED_HOME_ID,
      isArchived: false
    }
    const pairedWorker = {
      id: 'repo-1::/srv/wt/worker-1',
      hostId: PAIRED_HOST,
      runtimeOwnerEnvironmentId: PAIRED_ENV,
      instanceId: 'inst-worker-1',
      isArchived: false,
      workspaceLineage: {
        parentWorkspaceKey: PAIRED_KEY,
        parentInstanceId: RAW_HOME_ID,
        childInstanceId: 'inst-worker-1'
      }
    }
    const shareWorker = {
      id: 'repo-1::/srv/wt/worker-1',
      hostId: SHARE_HOST,
      runtimeOwnerEnvironmentId: SHARE_ENV,
      instanceId: 'inst-worker-1',
      isArchived: false,
      workspaceLineage: {
        parentWorkspaceKey: SHARE_KEY,
        parentInstanceId: SCOPED_HOME_ID,
        childInstanceId: 'inst-worker-1'
      }
    }
    // Hostless bucket was overwritten by paired host's lineageList.
    const overwrittenBucket = {
      parentWorkspaceKey: PAIRED_KEY,
      parentInstanceId: RAW_HOME_ID,
      childInstanceId: 'inst-worker-1'
    }
    type TestLineageRow = FolderLineageRow & { workspaceLineage?: unknown }
    const rows = new Map<string, TestLineageRow>([
      [composeWorktreeHostIdentity(PAIRED_HOST, pairedHomeRow.id), pairedHomeRow],
      [composeWorktreeHostIdentity(SHARE_HOST, shareHomeRow.id), shareHomeRow],
      [composeWorktreeHostIdentity(PAIRED_HOST, pairedWorker.id), pairedWorker],
      [composeWorktreeHostIdentity(SHARE_HOST, shareWorker.id), shareWorker]
    ])
    const parents = resolveFolderLineageParents(rows, (row) =>
      pickFolderLineageRecord(overwrittenBucket, row)
    )
    expect(parents.get(composeWorktreeHostIdentity(PAIRED_HOST, pairedWorker.id))?.id).toBe(
      PAIRED_KEY
    )
    expect(parents.get(composeWorktreeHostIdentity(SHARE_HOST, shareWorker.id))?.id).toBe(SHARE_KEY)
  })

  it('upgrades a seeded old profile with mixed tabs idempotently and sends zero remote closes', async () => {
    stopSharedCatalog = installSharedBotHostCatalog()
    await Promise.resolve()

    const legacyPairedSlice = emptySession({
      activeWorktreeId: PAIRED_KEY,
      activeTabId: 'agent-session:sess-teammate-home',
      unifiedTabs: {
        [PAIRED_KEY]: [
          {
            id: 'agent-session:sess-owner-home',
            entityId: 'sess-owner-home',
            groupId: 'g-1',
            worktreeId: PAIRED_KEY,
            executionHostId: PAIRED_HOST,
            contentType: 'agent-session',
            label: 'Owner Home',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          },
          {
            id: 'agent-session:sess-teammate-home',
            entityId: 'sess-teammate-home',
            groupId: 'g-1',
            worktreeId: PAIRED_KEY,
            executionHostId: SHARE_HOST,
            contentType: 'agent-session',
            label: 'Stray Share Home',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 2
          }
        ]
      },
      tabGroups: {
        [PAIRED_KEY]: [
          {
            id: 'g-1',
            worktreeId: PAIRED_KEY,
            tabOrder: ['agent-session:sess-owner-home', 'agent-session:sess-teammate-home'],
            activeTabId: 'agent-session:sess-teammate-home'
          }
        ]
      },
      activeTabIdByWorktree: { [PAIRED_KEY]: 'agent-session:sess-teammate-home' }
    })

    const legacyShareSlice = emptySession({
      activeWorktreeId: PAIRED_KEY,
      activeWorkspaceKey: PAIRED_KEY,
      unifiedTabs: {
        [PAIRED_KEY]: [
          {
            id: 'agent-session:sess-teammate-home',
            entityId: 'sess-teammate-home',
            groupId: 'g-share',
            worktreeId: PAIRED_KEY,
            executionHostId: SHARE_HOST,
            contentType: 'agent-session',
            label: 'Teammate Home',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      tabGroups: {
        [PAIRED_KEY]: [
          {
            id: 'g-share',
            worktreeId: PAIRED_KEY,
            tabOrder: ['agent-session:sess-teammate-home'],
            activeTabId: 'agent-session:sess-teammate-home'
          }
        ]
      }
    })

    const hydrated = await fetchWorkspaceSessionWithRuntimeHostOwners(
      {
        get: async (hostId) =>
          hostId === PAIRED_HOST
            ? legacyPairedSlice
            : hostId === SHARE_HOST
              ? legacyShareSlice
              : emptySession()
      },
      [],
      [PAIRED_HOST, SHARE_HOST]
    )

    // Paired bucket scrubbed of stray share tab; share partition migrated to scoped key without contention.
    expect(hydrated.session.unifiedTabs?.[PAIRED_KEY]?.map((t) => t.entityId)).toEqual([
      'sess-owner-home'
    ])
    expect(hydrated.session.unifiedTabs?.[SHARE_KEY]?.map((t) => t.entityId)).toEqual([
      'sess-teammate-home'
    ])
    expect(hydrated.session.unifiedTabs?.[SHARE_KEY]?.[0]?.worktreeId).toBe(SHARE_KEY)
    expect(hydrated.contestedHostWorkspaceSessions).toEqual({})

    // Idempotence: a second pass produces the exact same reference; conflict rule keeps scoped over raw.
    const migratedShare = normalizeSessionSliceForSharedHostSeparation(SHARE_HOST, legacyShareSlice)
    expect(normalizeSessionSliceForSharedHostSeparation(SHARE_HOST, migratedShare)).toBe(
      migratedShare
    )
    const conflictSlice = emptySession({
      activeTabIdByWorktree: {
        [PAIRED_KEY]: 'legacy-raw-tab',
        [SHARE_KEY]: 'newer-scoped-tab'
      }
    })
    expect(
      normalizeSessionSliceForSharedHostSeparation(SHARE_HOST, conflictSlice).activeTabIdByWorktree
    ).toEqual({ [SHARE_KEY]: 'newer-scoped-tab' })

    // Live mirror ownership rule also refuses to retain a share-stamped tab in a raw folder bucket.
    expect(
      isAgentSessionTabOfAnotherHost(
        useAppStore.getState(),
        { executionHostId: SHARE_HOST, worktreeId: PAIRED_KEY },
        PAIRED_HOST
      )
    ).toBe(false)

    // Legacy localStorage kept bot list normalizes on read (idempotent).
    localStorage.setItem(
      `orca.bots.pairedHostList.v2:${SHARE_HOST}`,
      JSON.stringify({
        bots: [
          makeBot({ hostId: SHARE_HOST, folderWorkspaceId: RAW_HOME_ID, chatSessionId: 's1' })
        ],
        homes: [
          { id: RAW_HOME_ID, name: 'Home', folderPath: '/srv/home', executionHostId: SHARE_HOST }
        ]
      })
    )
    const kept = readKeptBotHostList(SHARE_HOST)
    expect(kept?.bots[0]?.folderWorkspaceId).toBe(SCOPED_HOME_ID)
    expect(kept?.homes[0]?.id).toBe(SCOPED_HOME_ID)

    // Switching share folder row from `<raw>` to `shared~...` retires local stamp only and sends ZERO remote closes.
    const oldShareFolder = makeFolder({ id: RAW_HOME_ID, executionHostId: SHARE_HOST })
    const newShareFolder = makeFolder({ id: SCOPED_HOME_ID, executionHostId: SHARE_HOST })
    const merged = mergeFetchedFolderWorkspaceCatalog(
      { hostId: SHARE_HOST, folderWorkspaces: [newShareFolder] },
      [makeFolder({ id: RAW_HOME_ID, executionHostId: PAIRED_HOST }), oldShareFolder],
      []
    )
    expect(merged.removedFolderWorkspaces.map((f) => f.id)).toEqual([RAW_HOME_ID])
    expect(merged.folderWorkspaces.map((f) => `${f.executionHostId}:${f.id}`)).toEqual([
      `${PAIRED_HOST}:${RAW_HOME_ID}`,
      `${SHARE_HOST}:${SCOPED_HOME_ID}`
    ])
    const clearedOwners = clearRestoredFolderWorkspaceSessionOwners(
      { [PAIRED_KEY]: SHARE_HOST },
      { folderWorkspaces: [...merged.folderWorkspaces], projectGroups: [] },
      {
        hydratedHostIds: new Set([SHARE_HOST]),
        listedRuntimeHostIds: new Set([PAIRED_HOST, SHARE_HOST])
      }
    )
    expect(clearedOwners).toEqual({})
    expect(remoteRpcCalls).toEqual([])
  })
})
