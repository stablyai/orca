// Pairing wins display filter in the renderer: hiding a share behind a paired server keeps every
// open share tab, tab-group layout, folder workspace, selection, close-replay state and browser
// ownership intact while showing one paired row, stopping share mirroring, and restoring on unpair.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SharedBotHostsState,
  SharedBotHostView
} from '../../../../../shared/bots/shared-bot-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { isRepoHiddenFromProjects } from '../../../../../shared/project/catalog/hidden-projects'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { computeBotHostListing } from '@/lib/bot-host-listing'
import { useAppStore } from '@/store'
import { loadRuntimeHostCatalogs } from '@/store/host-catalog/host-catalog-fence'
import { followSharedHostsInRepoCatalog } from '@/store/repos/shared-host-repo-catalog'
import { planBrowserWorkspaceTabClose } from '@/runtime/browser/closing/browser-workspace-tab-close-plan'
import { knownRuntimeHostIds } from '../known-runtime-host-ids'
import { browserWorkspaceOwnedByRemovedEnvironment } from '../../web-session-tabs-sync/tab-projection/removed-environment-browser-retirement'
import { getReachableRuntimeSessionMirrorTargets } from '../../web-session-tabs-sync/subscriptions/runtime-session-mirror-targets'
import {
  agentHomeHostId,
  installSharedBotHostCatalog,
  maybeSharedBotHost,
  readKnownSharedBotHosts,
  readSharedBotHosts,
  sharedBotHostFor,
  sharedBotHostIdOf,
  sharedBotHostsAnswered
} from './shared-bot-host-catalog'

const PAIRED_ENV_ID = 'paired-env-1'
const SHARE_ENV_ID = 'shared-env-1'
const SHARE_HOST_ID = toRuntimeExecutionHostId(SHARE_ENV_ID)
const PAIRED_HOST_ID = toRuntimeExecutionHostId(PAIRED_ENV_ID)
const HOME_FOLDER_ID = 'folder-home-1'
const HOME_WORKTREE_ID = `folder:${HOME_FOLDER_ID}`

const SHARE_VIEW: SharedBotHostView = {
  environmentId: SHARE_ENV_ID,
  shareId: 'share-paired-1',
  botId: 'agent-release',
  botName: 'Release Manager',
  ownerName: 'Owner Alpha',
  link: 'live',
  holds: false,
  held: []
}

let uninstall: () => void = () => {}
let publishState: (state: SharedBotHostsState) => void = () => {}

beforeEach(async () => {
  vi.stubGlobal('window', {
    api: {
      sharedBotHosts: {
        list: async () => ({ hosts: [SHARE_VIEW], sharing: true }),
        onChanged: (listener: typeof publishState) => {
          publishState = listener
          return () => {}
        }
      },
      runtimeEnvironments: {
        list: async () => [{ id: PAIRED_ENV_ID }]
      }
    }
  })
  uninstall = installSharedBotHostCatalog(followSharedHostsInRepoCatalog(useAppStore))
  await sharedBotHostsAnswered()
})

afterEach(() => {
  uninstall()
  vi.unstubAllGlobals()
})

describe('display-only hide when a shared agent host is also paired', () => {
  it('keeps every share tab, layout, folder row and active selection while showing 1 row on Mac and restores on unpair', async () => {
    publishState({ hosts: [SHARE_VIEW], sharing: true })

    const sharedRepo = {
      id: 'repo-shared-1',
      path: '/shared/home',
      displayName: 'home',
      badgeColor: '#000',
      addedAt: 1,
      connectionId: null,
      executionHostId: SHARE_HOST_ID
    }
    const sharedFolder = {
      id: HOME_FOLDER_ID,
      name: 'Release Manager',
      folderPath: '/shared/home',
      executionHostId: SHARE_HOST_ID,
      projectGroupId: 'pg-shared',
      sortOrder: 0
    }
    const chatTab = {
      id: 'tab-chat-1',
      entityId: 'session-1',
      worktreeId: HOME_WORKTREE_ID,
      contentType: 'agent-session' as const,
      label: 'Release chat',
      executionHostId: SHARE_HOST_ID,
      isPreview: false,
      isPinned: false,
      generation: 1
    }
    const terminalTab = {
      id: 'tab-term-1',
      entityId: 'term-1',
      worktreeId: HOME_WORKTREE_ID,
      contentType: 'terminal' as const,
      label: 'Shell',
      executionHostId: SHARE_HOST_ID,
      isPreview: false,
      isPinned: false,
      generation: 1
    }
    const browserTab = {
      id: 'tab-browser-1',
      entityId: 'bw-1',
      worktreeId: HOME_WORKTREE_ID,
      contentType: 'browser' as const,
      label: 'Docs',
      executionHostId: SHARE_HOST_ID,
      isPreview: false,
      isPinned: false,
      generation: 1
    }
    const browserWorkspace: BrowserWorkspace = {
      id: 'bw-1',
      worktreeId: HOME_WORKTREE_ID,
      label: 'Docs',
      activePageId: 'bp-1',
      url: 'https://docs.example',
      title: 'Docs',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1
    }
    const browserPage: BrowserPage = {
      id: 'bp-1',
      workspaceId: 'bw-1',
      worktreeId: HOME_WORKTREE_ID,
      url: 'https://docs.example',
      title: 'Docs',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1,
      browserRuntimeEnvironmentId: SHARE_ENV_ID
    }
    const tabGroups = [
      {
        id: 'group-1',
        worktreeId: HOME_WORKTREE_ID,
        activeTabId: chatTab.id,
        tabOrder: [chatTab.id, terminalTab.id, browserTab.id]
      }
    ]
    const layout = { type: 'leaf' as const, groupId: 'group-1' }
    const pairedStatus = runtimeEnvironmentStatusFromSnapshot({
      environmentId: PAIRED_ENV_ID,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only capabilities and runtimeId.
      status: {
        runtimeId: 'rt-paired',
        capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY]
      } as RuntimeStatus,
      verification: 'verified',
      transport: 'ready'
    })
    const shareStatus = runtimeEnvironmentStatusFromSnapshot({
      environmentId: SHARE_ENV_ID,
      pairingRevision: 0,
      sequence: 1,
      checkedAt: 1,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mirror targets read only runtimeId.
      status: { runtimeId: 'rt-share' } as RuntimeStatus,
      verification: 'verified',
      transport: 'ready',
      sharedHost: true
    })

    useAppStore.setState({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture populates the fields read by purge and ownership selectors.
      repos: [sharedRepo] as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture populates folder workspace fields read by purge.
      folderWorkspaces: [sharedFolder] as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture populates tab fields read by purge.
      unifiedTabsByWorktree: { [HOME_WORKTREE_ID]: [chatTab, terminalTab, browserTab] } as never,
      groupsByWorktree: { [HOME_WORKTREE_ID]: tabGroups },
      activeGroupIdByWorktree: { [HOME_WORKTREE_ID]: 'group-1' },
      layoutByWorktree: { [HOME_WORKTREE_ID]: layout },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture populates terminal tabs read by purge.
      tabsByWorktree: {
        [HOME_WORKTREE_ID]: [
          { id: 'term-1', worktreeId: HOME_WORKTREE_ID, ptyId: `remote:${SHARE_ENV_ID}:pty-1` }
        ]
      } as never,
      browserTabsByWorktree: { [HOME_WORKTREE_ID]: [browserWorkspace] },
      browserPagesByWorkspace: { 'bw-1': [browserPage] },
      activeWorktreeId: HOME_WORKTREE_ID,
      activeWorkspaceExecutionHostId: SHARE_HOST_ID,
      runtimeEnvironmentCatalogHydrated: true,
      runtimeEnvironmentCatalogSettled: true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: paired server entry with required catalog fields.
      runtimeEnvironments: [
        { id: PAIRED_ENV_ID, name: 'team-server', createdAt: 1, pairingRevision: 1 }
      ] as never
    })

    // Pairing the same host flips the share to `hidden: true`.
    publishState({ hosts: [{ ...SHARE_VIEW, hidden: true }], sharing: true })

    const afterHide = useAppStore.getState()
    // Every open share tab, tab-group layout, folder row, and active selection stays intact.
    expect(afterHide.unifiedTabsByWorktree[HOME_WORKTREE_ID]?.map((tab) => tab.id)).toEqual([
      chatTab.id,
      terminalTab.id,
      browserTab.id
    ])
    expect(afterHide.tabsByWorktree[HOME_WORKTREE_ID]?.map((tab) => tab.id)).toEqual(['term-1'])
    expect(afterHide.groupsByWorktree[HOME_WORKTREE_ID]).toEqual(tabGroups)
    expect(afterHide.activeGroupIdByWorktree[HOME_WORKTREE_ID]).toBe('group-1')
    expect(afterHide.layoutByWorktree[HOME_WORKTREE_ID]).toEqual(layout)
    expect(afterHide.folderWorkspaces.map((folder) => folder.id)).toContain(HOME_FOLDER_ID)
    expect(afterHide.activeWorktreeId).toBe(HOME_WORKTREE_ID)
    expect(afterHide.activeWorkspaceExecutionHostId).toBe(SHARE_HOST_ID)
    expect(afterHide.repos.map((repo) => repo.id)).toContain(sharedRepo.id)
    expect(isRepoHiddenFromProjects(sharedRepo)).toBe(true)

    // Liveness and ownership APIs still know the hidden share.
    expect(readKnownSharedBotHosts()).toHaveLength(1)
    expect(knownRuntimeHostIds([PAIRED_ENV_ID])?.has(SHARE_ENV_ID)).toBe(true)
    expect(sharedBotHostFor({ kind: 'environment', environmentId: SHARE_ENV_ID })).not.toBeNull()
    expect(maybeSharedBotHost(SHARE_ENV_ID)).toBe(true)
    expect(
      browserWorkspaceOwnedByRemovedEnvironment(afterHide, browserWorkspace, PAIRED_ENV_ID)
    ).toBe(false)
    expect(
      planBrowserWorkspaceTabClose({
        state: afterHide,
        workspaceId: 'bw-1',
        focusedEnvironmentId: SHARE_ENV_ID,
        isEnvironmentActive: () => true
      })
    ).toEqual({
      hostEnvironmentIds: [SHARE_ENV_ID],
      closesLocally: false,
      removesVisibleTab: false
    })

    // Display, listing, mirroring and Home routing omit the hidden share so Mac shows 1 paired row.
    expect(readSharedBotHosts()).toEqual([])
    expect(sharedBotHostIdOf(SHARE_VIEW.botId)).toBeNull()
    expect(agentHomeHostId(HOME_WORKTREE_ID, { botId: SHARE_VIEW.botId })).toBeNull()
    const listingWhilePaired = computeBotHostListing(
      {
        runtimeEnvironments: afterHide.runtimeEnvironments,
        runtimeEnvironmentCatalogHydrated: true,
        folderWorkspaces: afterHide.folderWorkspaces,
        runtimeStatusByEnvironmentId: new Map([[PAIRED_ENV_ID, pairedStatus]]),
        sharedBotHosts: readSharedBotHosts(),
        sharedBotHostsHydrated: true
      },
      { state: () => null, updateNeeded: [] },
      { webClient: false }
    )
    expect(listingWhilePaired.hosts.map((host) => host.hostId)).toEqual(['local', PAIRED_HOST_ID])

    const mirrorTargets = getReachableRuntimeSessionMirrorTargets({
      runtimeEnvironments: afterHide.runtimeEnvironments,
      runtimeStatusByEnvironmentId: new Map([
        [PAIRED_ENV_ID, pairedStatus],
        [SHARE_ENV_ID, shareStatus]
      ]),
      projectGroups: [
        { id: 'pg-shared', connectionId: null, executionHostId: SHARE_HOST_ID },
        { id: 'pg-paired', connectionId: null, executionHostId: PAIRED_HOST_ID }
      ],
      sharedHostEnvironmentIds: new Set(readSharedBotHosts().map((host) => host.environmentId))
    })
    expect(mirrorTargets.map((target) => target.environmentId)).toEqual([PAIRED_ENV_ID])

    // Host catalog load skips RPCs to the hidden share while still reporting it in onListed.
    const loadedHosts: string[] = []
    let listedHosts: readonly string[] = []
    await loadRuntimeHostCatalogs(
      useAppStore.getState,
      'folder-workspaces',
      async (target) => void loadedHosts.push(target.environmentId),
      () => true,
      (ids) => {
        listedHosts = ids
      }
    )
    expect(loadedHosts).toEqual([PAIRED_ENV_ID])
    expect(listedHosts).toContain(PAIRED_ENV_ID)
    expect(listedHosts).toContain(SHARE_ENV_ID)

    // Unpairing clears `hidden` and brings the share row back live on Mac.
    publishState({ hosts: [SHARE_VIEW], sharing: true })
    expect(readSharedBotHosts()).toEqual([SHARE_VIEW])
    const listingAfterUnpair = computeBotHostListing(
      {
        runtimeEnvironments: [],
        runtimeEnvironmentCatalogHydrated: true,
        folderWorkspaces: afterHide.folderWorkspaces,
        runtimeStatusByEnvironmentId: new Map(),
        sharedBotHosts: readSharedBotHosts(),
        sharedBotHostsHydrated: true
      },
      { state: () => null, updateNeeded: [] },
      { webClient: false }
    )
    expect(listingAfterUnpair.hosts.map((host) => host.hostId)).toEqual(['local', SHARE_HOST_ID])

    // Actual share revocation removes the view and triggers the purge.
    publishState({ hosts: [], sharing: true })
    const afterRevoke = useAppStore.getState()
    expect(afterRevoke.repos.map((repo) => repo.id)).not.toContain(sharedRepo.id)
    expect(afterRevoke.folderWorkspaces.map((folder) => folder.id)).not.toContain(HOME_FOLDER_ID)
    expect(afterRevoke.unifiedTabsByWorktree[HOME_WORKTREE_ID] ?? []).toEqual([])
    expect(afterRevoke.tabsByWorktree[HOME_WORKTREE_ID] ?? []).toEqual([])
  })
})
