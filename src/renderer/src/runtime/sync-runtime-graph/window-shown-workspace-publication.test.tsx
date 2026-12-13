// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { withTeammateViewGlobalsRouted } from '@/lib/workspace/persistence/workspace-session-view-routing'
import type { RuntimeRendererSyncWindowGraph } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import {
  refreshLocalRuntimeCapabilities,
  setLocalRuntimeCapabilitiesForTests
} from '../hosts/capabilities/local-runtime-capabilities'
import { offerTeamSharing } from '../hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import { endTeammateView, viewTeammateWorkspace } from '../teammate-view/teammate-view-owner'
import { useRuntimeGraphSync } from './use-runtime-graph-sync'

let stopSharing = (): void => {}

beforeEach(async () => {
  vi.useFakeTimers()
  stopSharing = (await offerTeamSharing()).stop
})

afterEach(() => {
  stopSharing()
  setLocalRuntimeCapabilitiesForTests(null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('publishes live shownWorkspace across teammate views, local, paired, and start screen while persistence keeps the return target', async () => {
  const graphs: RuntimeRendererSyncWindowGraph[] = []
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      ...window.api?.runtime,
      getStatus: vi.fn(async () => ({
        runtimeId: 'local-runtime',
        rendererGraphEpoch: 1,
        graphStatus: 'ready' as const,
        authoritativeWindowId: 7,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: [SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY]
      })),
      syncWindowGraph: vi.fn(async (graph: RuntimeRendererSyncWindowGraph) => {
        graphs.push(graph)
        return {
          runtimeId: 'local-runtime',
          rendererGraphEpoch: 1,
          graphStatus: 'ready' as const,
          authoritativeWindowId: 7,
          liveTabCount: 0,
          liveLeafCount: 0
        }
      })
    },
    runtimeEnvironments: {
      ...window.api?.runtimeEnvironments,
      getStatus: vi.fn(async () => ({ ok: false, error: 'offline' }))
    }
  })

  await refreshLocalRuntimeCapabilities()
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      workspaceSessionReady: true
    },
    true
  )
  useAppStore.getState().setActiveWorktree('repo::/owner-a', 'local')

  const { unmount } = renderHook(() => useRuntimeGraphSync())
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(graphs.at(-1)?.shownWorkspace).toEqual({
      hostId: 'local',
      worktreeId: 'repo::/owner-a'
    })

    // Enter teammate view B: graph reports B while persisted session still keeps owner A.
    act(() => {
      viewTeammateWorkspace(
        { id: 'ivy', hostId: 'local', folderWorkspaceId: 'f1', shareViewer: undefined },
        'acct-maya',
        'people-row'
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(graphs.at(-1)?.shownWorkspace).toEqual({
      hostId: 'runtime:teammate-view%3Aperson%3Af1%3Aivy%3Aacct-maya',
      worktreeId: 'person:f1:ivy:acct-maya'
    })

    const stateInView = useAppStore.getState()
    const persisted = withTeammateViewGlobalsRouted(
      {
        activeWorktreeId: stateInView.activeWorktreeId,
        activeWorkspaceKey: 'folder:f1',
        activeWorkspaceExecutionHostId: stateInView.activeWorkspaceExecutionHostId
      },
      stateInView,
      new Map()
    )
    expect(persisted).toMatchObject({
      activeWorktreeId: 'repo::/owner-a',
      activeWorkspaceKey: 'worktree:repo::/owner-a',
      activeWorkspaceExecutionHostId: 'local'
    })

    // Leave teammate view back to owner A.
    act(() => {
      endTeammateView('folder:f1', 'back')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(graphs.at(-1)?.shownWorkspace).toEqual({
      hostId: 'local',
      worktreeId: 'repo::/owner-a'
    })

    // Switch to a paired server workspace, then back to the start screen.
    act(() => {
      useAppStore.getState().setActiveWorktree('repo::/paired-b', 'runtime:devbox')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(graphs.at(-1)?.shownWorkspace).toEqual({
      hostId: 'runtime:devbox',
      worktreeId: 'repo::/paired-b'
    })

    act(() => {
      useAppStore.getState().setActiveWorktree(null)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(graphs.at(-1)?.shownWorkspace).toBeNull()
  } finally {
    unmount()
  }
})
