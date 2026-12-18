import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_HEADLESS_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { BrowserTabCreateParams } from '../../../../../shared/rpc-contract/browser/browser-tab-create-params'
import { selectBrowserLinkDestination } from '@/lib/browser/navigation/browser-link-destination'
import type { BrowserLinkDestination } from '@/lib/browser/navigation/browser-link-destination'
import { setFrameDrawnServerWorkspaces } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { useAppStore } from '@/store/index'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { resetWebSessionBrowserPlacementsForTests } from '../placement/web-session-browser-placement'
import { resolveWebRuntimeBrowserClientTargetGroup } from './web-runtime-browser-client-target-group'
import { createWebRuntimeSessionBrowserTabOnHost } from './web-runtime-browser-creation'

const ENV = 'env-paired'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WT = 'wt-paired'
const SOURCE_GROUP_ID = 'group-source'
const SOURCE_TAB_ID = 'tab-source'
const initialState = useAppStore.getState()

const callRuntimeEnv = vi.fn()
const prepareClientPlacement = vi.fn()

function seedWorkspace(capabilities: readonly string[], frameDrawn: boolean) {
  setFrameDrawnServerWorkspaces(ENV, frameDrawn ? new Set([WT]) : new Set())
  const worktree = makeWorktree({ id: WT, repoId: 'repo-1', runtimeOwnerEnvironmentId: ENV })
  useAppStore.setState({
    ...initialState,
    repos: [],
    worktreesByRepo: { 'repo-1': [worktree] },
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: HOST_ID,
    settings: {
      ...(initialState.settings ?? getDefaultSettings('')),
      openLinksInAppPlacement: 'split',
      browserClientHostedRemoteEnabled: false
    },
    runtimeStatusByEnvironmentId: new Map([
      [
        ENV,
        {
          checkedAt: 1,
          status: {
            runtimeId: ENV,
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            capabilities: [...capabilities]
          }
        }
      ]
    ]),
    groupsByWorktree: {
      [WT]: [
        {
          id: SOURCE_GROUP_ID,
          worktreeId: WT,
          activeTabId: SOURCE_TAB_ID,
          tabOrder: [SOURCE_TAB_ID],
          recentTabIds: [SOURCE_TAB_ID]
        }
      ]
    },
    layoutByWorktree: { [WT]: { type: 'leaf', groupId: SOURCE_GROUP_ID } },
    activeGroupIdByWorktree: { [WT]: SOURCE_GROUP_ID },
    unifiedTabsByWorktree: {
      [WT]: [
        {
          id: SOURCE_TAB_ID,
          entityId: 'chat-1',
          groupId: SOURCE_GROUP_ID,
          worktreeId: WT,
          executionHostId: HOST_ID,
          contentType: 'terminal',
          label: 'Bot Item',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    browserTabsByWorktree: {},
    browserPagesByWorkspace: {},
    remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({})
  })
}

const linkDestination: BrowserLinkDestination = {
  worktreeId: WT,
  executionHostId: HOST_ID,
  browserRuntimeEnvironmentId: ENV,
  profileHostId: HOST_ID,
  sessionProfileId: null,
  sessionPartition: null,
  resource: { kind: 'website', url: 'https://example.test/docs' }
}

const linkIntent = {
  sourceTabId: SOURCE_TAB_ID,
  workspaceId: WT,
  hostId: HOST_ID,
  initialGroupId: SOURCE_GROUP_ID
}

beforeEach(() => {
  callRuntimeEnv.mockReset()
  prepareClientPlacement.mockReset().mockResolvedValue({ kind: 'server' })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: callRuntimeEnv,
        prepareBrowserClientHostPlacement: prepareClientPlacement
      }
    }
  })
})

afterEach(() => {
  setFrameDrawnServerWorkspaces(ENV, new Set())
  resetWebSessionBrowserPlacementsForTests()
  _resetLayoutFramePositionForTests()
  useAppStore.setState(
    {
      ...initialState,
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles(
        initialState.remoteBrowserPageHandlesByPageId
      )
    },
    true
  )
  vi.unstubAllGlobals()
})

describe('paired web link split open', () => {
  it('never draws an empty group, sends targetGroupId with groupSplit, and restores layout on failure', async () => {
    seedWorkspace(
      [
        BROWSER_HEADLESS_RUNTIME_CAPABILITY,
        BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
        BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY,
        BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY
      ],
      true
    )
    const beforeGroups = useAppStore.getState().groupsByWorktree[WT]
    const beforeLayout = useAppStore.getState().layoutByWorktree[WT]
    const beforeActiveGroup = useAppStore.getState().activeGroupIdByWorktree[WT]

    let emptyGroupObserved = false
    let stagedSplitGroupId: string | undefined
    const unsubscribe = useAppStore.subscribe((state) => {
      const groups = state.groupsByWorktree[WT] ?? []
      if (groups.some((group) => group.tabOrder.length === 0)) {
        emptyGroupObserved = true
      }
      const added = groups.find((group) => group.id !== SOURCE_GROUP_ID)
      if (added) {
        stagedSplitGroupId = added.id
      }
    })

    callRuntimeEnv.mockResolvedValueOnce({
      ok: false,
      error: { code: 'invalid_argument', message: 'host refused create' }
    })

    try {
      const selection = selectBrowserLinkDestination(
        useAppStore.getState(),
        linkDestination,
        linkIntent
      )
      expect(selection).toEqual({
        status: 'ready',
        split: { sourceGroupId: SOURCE_GROUP_ID, splitDirection: 'right', activate: false },
        match: null
      })
      if (selection.status !== 'ready') {
        throw new Error('expected ready selection')
      }
      const target = resolveWebRuntimeBrowserClientTargetGroup(
        useAppStore.getState(),
        { workspaceId: WT, targetGroupId: selection.groupId, split: selection.split },
        ENV
      )
      const created = await createWebRuntimeSessionBrowserTabOnHost(
        {
          worktreeId: WT,
          environmentId: ENV,
          url: 'https://example.test/docs',
          placementPreference: 'server',
          ...target
        },
        ENV
      )
      expect(created).toBe(false)
    } finally {
      unsubscribe()
    }

    expect(emptyGroupObserved).toBe(false)
    expect(stagedSplitGroupId).toEqual(expect.any(String))

    const tabCreateCall = callRuntimeEnv.mock.calls.find(
      ([req]) => req?.method === 'browser.tabCreate'
    )?.[0]
    const parsedParams = BrowserTabCreateParams.parse(tabCreateCall?.params)
    expect(parsedParams.targetGroupId).toBe(stagedSplitGroupId)
    expect(parsedParams.groupSplit).toEqual({
      besideGroupId: SOURCE_GROUP_ID,
      direction: 'right'
    })

    // Failed open discards the staged placeholder and collapses the split back to the original layout.
    expect(useAppStore.getState().groupsByWorktree[WT]).toEqual(beforeGroups)
    expect(useAppStore.getState().layoutByWorktree[WT]).toEqual(beforeLayout)
    expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe(beforeActiveGroup)
    expect(useAppStore.getState().browserTabsByWorktree[WT] ?? []).toEqual([])
  })

  it('opens in the source group on a frame-drawn host without groupSplit capability, and splits locally on non-frame-drawn hosts', () => {
    seedWorkspace(
      [BROWSER_HEADLESS_RUNTIME_CAPABILITY, BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY],
      true
    )
    expect(
      selectBrowserLinkDestination(useAppStore.getState(), linkDestination, linkIntent)
    ).toEqual({
      status: 'ready',
      groupId: SOURCE_GROUP_ID,
      match: null
    })
    expect(
      resolveWebRuntimeBrowserClientTargetGroup(
        useAppStore.getState(),
        {
          workspaceId: WT,
          split: { sourceGroupId: SOURCE_GROUP_ID, splitDirection: 'right', activate: false }
        },
        ENV
      )
    ).toEqual({
      targetGroupId: SOURCE_GROUP_ID,
      clientTargetGroupId: SOURCE_GROUP_ID
    })

    // Hosts that do not draw their own layout keep window-owned splits without needing the capability.
    seedWorkspace(
      [BROWSER_HEADLESS_RUNTIME_CAPABILITY, BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY],
      false
    )
    expect(
      selectBrowserLinkDestination(useAppStore.getState(), linkDestination, linkIntent)
    ).toEqual({
      status: 'ready',
      split: { sourceGroupId: SOURCE_GROUP_ID, splitDirection: 'right', activate: false },
      match: null
    })
  })

  it('opens in an existing neighbor pane on a frame-drawn host without groupSplit capability', () => {
    const NEIGHBOR_GROUP_ID = 'group-neighbor'
    seedWorkspace(
      [BROWSER_HEADLESS_RUNTIME_CAPABILITY, BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY],
      true
    )
    const state = useAppStore.getState()
    useAppStore.setState({
      groupsByWorktree: {
        [WT]: [
          ...(state.groupsByWorktree[WT] ?? []),
          {
            id: NEIGHBOR_GROUP_ID,
            worktreeId: WT,
            activeTabId: 'tab-neighbor',
            tabOrder: ['tab-neighbor'],
            recentTabIds: ['tab-neighbor']
          }
        ]
      },
      layoutByWorktree: {
        [WT]: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', groupId: SOURCE_GROUP_ID },
          second: { type: 'leaf', groupId: NEIGHBOR_GROUP_ID }
        }
      },
      unifiedTabsByWorktree: {
        [WT]: [
          ...(state.unifiedTabsByWorktree[WT] ?? []),
          {
            id: 'tab-neighbor',
            entityId: 'chat-neighbor',
            groupId: NEIGHBOR_GROUP_ID,
            worktreeId: WT,
            executionHostId: HOST_ID,
            contentType: 'terminal',
            label: 'Neighbor Pane',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      }
    })
    expect(
      selectBrowserLinkDestination(useAppStore.getState(), linkDestination, linkIntent)
    ).toEqual({
      status: 'ready',
      groupId: NEIGHBOR_GROUP_ID,
      match: null
    })
  })

  it('applies the stagedGroupId fallback only to split creates on session-mirror hosts', async () => {
    const OTHER_GROUP_ID = 'group-other'
    const seedTwoPaneMirrorHost = () => {
      seedWorkspace(
        [BROWSER_HEADLESS_RUNTIME_CAPABILITY, BROWSER_SCREENCAST_RUNTIME_CAPABILITY],
        false
      )
      const state = useAppStore.getState()
      useAppStore.setState({
        groupsByWorktree: {
          [WT]: [
            ...(state.groupsByWorktree[WT] ?? []),
            {
              id: OTHER_GROUP_ID,
              worktreeId: WT,
              activeTabId: 'tab-other',
              tabOrder: ['tab-other'],
              recentTabIds: ['tab-other']
            }
          ]
        },
        layoutByWorktree: {
          [WT]: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', groupId: SOURCE_GROUP_ID },
            second: { type: 'leaf', groupId: OTHER_GROUP_ID }
          }
        },
        unifiedTabsByWorktree: {
          [WT]: [
            ...(state.unifiedTabsByWorktree[WT] ?? []),
            {
              id: 'tab-other',
              entityId: 'chat-2',
              groupId: OTHER_GROUP_ID,
              worktreeId: WT,
              executionHostId: HOST_ID,
              contentType: 'terminal',
              label: 'Other Pane',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 2
            }
          ]
        }
      })
    }
    const mirrorHostMintedPageInOtherGroup = (remotePageId: string) => {
      const created = useAppStore.getState().createBrowserTab(WT, 'https://example.test/mirrored', {
        activate: false,
        browserPageId: remotePageId,
        browserRuntimeEnvironmentId: ENV,
        executionHostId: HOST_ID,
        targetGroupId: OTHER_GROUP_ID
      })
      const localPageId = useAppStore.getState().browserPagesByWorkspace[created.id]?.[0]?.id
      if (!localPageId) {
        throw new Error('expected mirrored local page')
      }
      useAppStore.getState().setRemoteBrowserPageHandle(localPageId, {
        environmentId: ENV,
        remotePageId
      })
      return { workspaceId: created.id, localPageId }
    }

    // Plain create without targetGroupId: rehoming discards staging, and any mirrored pane counts.
    seedTwoPaneMirrorHost()
    callRuntimeEnv.mockImplementation(async (req: { method?: string }) => {
      if (req.method === 'browser.tabCreate') {
        mirrorHostMintedPageInOtherGroup('host-minted-plain')
        return { ok: true, result: { browserPageId: 'host-minted-plain' } }
      }
      if (req.method === 'session.tabs.list') {
        return { ok: false, error: { code: 'timeout', message: 'refresh failed' } }
      }
      return { ok: true, result: { closed: true } }
    })
    await expect(
      createWebRuntimeSessionBrowserTabOnHost(
        {
          worktreeId: WT,
          environmentId: ENV,
          url: 'https://example.test/plain',
          placementPreference: 'server'
        },
        ENV
      )
    ).resolves.toBe(true)
    expect(callRuntimeEnv.mock.calls.some(([req]) => req?.method === 'browser.tabClose')).toBe(
      false
    )

    // Split create: rehoming discards staging, yet the staged split group remains the expected group.
    callRuntimeEnv.mockClear()
    seedTwoPaneMirrorHost()
    let mirroredSplit: { workspaceId: string; localPageId: string } | null = null
    let closed = false
    callRuntimeEnv.mockImplementation(async (req: { method?: string }) => {
      if (req.method === 'browser.tabCreate') {
        mirroredSplit = mirrorHostMintedPageInOtherGroup('host-minted-split')
        return { ok: true, result: { browserPageId: 'host-minted-split' } }
      }
      if (req.method === 'browser.tabClose') {
        closed = true
        if (mirroredSplit) {
          useAppStore.getState().removeRemoteBrowserPageHandle(mirroredSplit.localPageId)
          useAppStore.getState().closeBrowserTab(mirroredSplit.workspaceId, { reason: 'cleanup' })
        }
        return { ok: true, result: { closed: true } }
      }
      if (req.method === 'session.tabs.list') {
        return closed
          ? {
              ok: true,
              result: {
                worktree: WT,
                publicationEpoch: 'epoch-1',
                snapshotVersion: 2,
                activeGroupId: null,
                activeTabId: null,
                activeTabType: null,
                tabs: []
              }
            }
          : { ok: false, error: { code: 'timeout', message: 'refresh failed' } }
      }
      return { ok: true, result: {} }
    })
    await expect(
      createWebRuntimeSessionBrowserTabOnHost(
        {
          worktreeId: WT,
          environmentId: ENV,
          url: 'https://example.test/split',
          placementPreference: 'server',
          split: { sourceGroupId: SOURCE_GROUP_ID, splitDirection: 'right', activate: false }
        },
        ENV
      )
    ).resolves.toBe(false)
    expect(callRuntimeEnv.mock.calls.some(([req]) => req?.method === 'browser.tabClose')).toBe(true)
  })
})
