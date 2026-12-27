// @vitest-environment happy-dom

import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { useStore } from 'zustand'
import { useFileExplorerHostMode, type FileExplorerHostMode } from './use-file-explorer-host-mode'

type FakeState = {
  sshTargetLabels: Map<string, string>
  runtimeEnvironments: { id: string; name: string }[]
  sshStateByEnvironment: Map<
    string,
    { targetLabels: Map<string, string>; removedTargetLabels: Map<string, string> }
  >
  fileSearchStateByWorktree: Record<string, { seedRequestId?: number; focusRequestId?: number }>
  pendingExplorerReveal: { worktreeId: string; filePath: string; requestId: number } | null
}

let mockStore: StoreApi<FakeState>

vi.mock('@/store', () => {
  const api = () => mockStore
  const useAppStore = <T,>(selector: (state: FakeState) => T): T => useStore(api(), selector)
  useAppStore.subscribe = (listener: (s: FakeState, p: FakeState) => void) =>
    api().subscribe(listener)
  useAppStore.getState = () => api().getState()
  return { useAppStore }
})
const { ownerKind } = vi.hoisted(() => ({ ownerKind: { current: 'local' } }))
vi.mock('@/lib/files/explorer/file-explorer-operation-owner', () => ({
  getFileExplorerOperationOwnerFromState: (state: FakeState) =>
    !state || ownerKind.current === 'unresolved'
      ? { kind: 'unresolved' }
      : ownerKind.current === 'local'
        ? { kind: 'local' }
        : {
            kind: 'runtime',
            environmentId: ownerKind.current,
            executionHostId: `ssh:${ownerKind.current}`
          }
}))
const { visitKeys, listed } = vi.hoisted(() => {
  const visitKeys: (string | null)[] = []
  const listed: { listing: { resolvedPath: string } | null } = { listing: null }
  return { visitKeys, listed }
})
vi.mock('./use-file-explorer-host-browser', () => ({
  useFileExplorerHostBrowser: ({ visitKey }: { visitKey: string | null }) => {
    visitKeys.push(visitKey)
    return { listing: listed.listing }
  }
}))

let root: Root
let latest: FileExplorerHostMode

// The Host mode state each reveal request was first handled under, as the tree's reveal effect sees it.
let revealsSeenWhileHostActive: boolean[] = []

function Harness({ worktreeId = 'wt-1' }: { worktreeId?: string }): null {
  latest = useFileExplorerHostMode({
    activeWorktreeId: worktreeId,
    worktreePath: '/repo',
    showDotfiles: true
  })
  const reveal = useStore(mockStore, (state) => state.pendingExplorerReveal)
  const { active } = latest
  useEffect(() => {
    if (reveal) {
      revealsSeenWhileHostActive.push(active)
    }
  }, [reveal, active])
  return null
}

beforeEach(async () => {
  ownerKind.current = 'local'
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mockStore = createStore<FakeState>(() => ({
    sshTargetLabels: new Map(),
    runtimeEnvironments: [],
    sshStateByEnvironment: new Map(),
    fileSearchStateByWorktree: {},
    pendingExplorerReveal: null
  }))
  revealsSeenWhileHostActive = []
  listed.listing = null
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { fs: { browseHostDir: vi.fn(), resolveHostBrowseEntry: vi.fn() } }
  })
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Harness />))
})

afterEach(() => {
  act(() => root.unmount())
})

const api = () => mockStore

describe('useFileExplorerHostMode', () => {
  it('returns to Project mode when a workspace Contents search is requested', async () => {
    await act(async () => latest.enter())
    expect(latest.active).toBe(true)

    await act(async () =>
      api().setState({ fileSearchStateByWorktree: { 'wt-1': { focusRequestId: 1 } } })
    )
    expect(latest.active).toBe(false)

    await act(async () => latest.enter())
    await act(async () =>
      api().setState({
        fileSearchStateByWorktree: { 'wt-1': { focusRequestId: 1, seedRequestId: 3 } }
      })
    )
    expect(latest.active).toBe(false)
  })

  it('returns to Project mode before the tree handles a Reveal in Explorer request', async () => {
    await act(async () => latest.enter())
    expect(latest.active).toBe(true)

    await act(async () =>
      api().setState({
        pendingExplorerReveal: { worktreeId: 'wt-1', filePath: '/repo/src/a.ts', requestId: 1 }
      })
    )

    expect(latest.active).toBe(false)
    expect(revealsSeenWhileHostActive, 'the reveal is first handled uncovered').toEqual([false])
    expect(api().getState().pendingExplorerReveal?.requestId, 'the request is left to land').toBe(1)
  })

  it('keeps the filter while refreshing a folder and clears it in the next folder', async () => {
    await act(async () => latest.enter())
    listed.listing = { resolvedPath: '/repo' }
    await act(async () => root.render(<Harness />))
    await act(async () => latest.setFilterQuery('src'))

    listed.listing = { resolvedPath: '/repo' }
    await act(async () => root.render(<Harness />))
    expect(latest.filterQuery, 'a refresh of the same folder keeps the filter').toBe('src')

    listed.listing = { resolvedPath: '/repo/src' }
    await act(async () => root.render(<Harness />))
    expect(latest.filterQuery, 'the next folder starts unfiltered').toBe('')
  })

  it('ignores reveal requests for other workspaces', async () => {
    await act(async () => latest.enter())

    await act(async () =>
      api().setState({
        pendingExplorerReveal: { worktreeId: 'wt-2', filePath: '/other/a.ts', requestId: 1 }
      })
    )

    expect(latest.active).toBe(true)
  })

  it('ignores search requests for other workspaces', async () => {
    await act(async () => latest.enter())

    await act(async () =>
      api().setState({ fileSearchStateByWorktree: { 'wt-2': { focusRequestId: 1 } } })
    )

    expect(latest.active).toBe(true)
  })

  it('ends Host mode when the user leaves the workspace, even after coming back', async () => {
    await act(async () => latest.enter())
    await act(async () => latest.setFilterQuery('notes'))
    expect(latest.active).toBe(true)

    await act(async () => root.render(<Harness worktreeId="wt-2" />))
    expect(latest.active).toBe(false)

    await act(async () => root.render(<Harness worktreeId="wt-1" />))
    expect(latest.active).toBe(false)
    expect(latest.filterQuery).toBe('')
  })

  it('gives every entry a fresh browsing session so an old listing never reappears', async () => {
    await act(async () => latest.enter())
    const firstVisit = visitKeys.at(-1)
    await act(async () => latest.exit())
    expect(visitKeys.at(-1)).toBeNull()

    await act(async () => latest.enter())

    expect(firstVisit).not.toBeNull()
    expect(visitKeys.at(-1)).not.toBeNull()
    expect(visitKeys.at(-1)).not.toBe(firstVisit)
  })

  it('ends Host mode when the host becomes unavailable, even after it returns', async () => {
    await act(async () => latest.enter())
    expect(latest.active).toBe(true)

    ownerKind.current = 'unresolved'
    await act(async () => api().setState({ fileSearchStateByWorktree: {} }))
    expect(latest.active).toBe(false)

    ownerKind.current = 'local'
    await act(async () => api().setState({ fileSearchStateByWorktree: {} }))
    expect(latest.active).toBe(false)
  })

  it("labels a runtime-owned SSH host by the runtime's name for that target", async () => {
    ownerKind.current = 'env-1'
    await act(async () =>
      api().setState({
        sshStateByEnvironment: new Map([
          [
            'env-1',
            { targetLabels: new Map([['env-1', 'GPU box']]), removedTargetLabels: new Map() }
          ]
        ])
      })
    )

    expect(latest.available).toBe(true)
    expect(latest.hostLabel).toBe('GPU box')
  })

  it('ends Host mode when the workspace is repointed to another host', async () => {
    ownerKind.current = 'env-1'
    await act(async () => api().setState({ fileSearchStateByWorktree: {} }))
    await act(async () => latest.enter())
    expect(latest.active).toBe(true)

    ownerKind.current = 'env-2'
    await act(async () => api().setState({ fileSearchStateByWorktree: {} }))
    expect(latest.active).toBe(false)

    ownerKind.current = 'env-1'
    await act(async () => api().setState({ fileSearchStateByWorktree: {} }))
    expect(latest.active).toBe(false)
  })
})
