import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_HEADLESS_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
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
      ...initialState.settings,
      openLinksInAppPlacement: 'split',
      browserClientHostedRemoteEnabled: false
    } as typeof initialState.settings,
    runtimeStatusByEnvironmentId: new Map([
      [
        ENV,
        {
          environmentId: ENV,
          connected: true,
          status: {
            runtimeId: ENV,
            capabilities: [...capabilities]
          }
        } as never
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
})
