// @vitest-environment happy-dom
// Perf contract (#90330): a reconnect reads each missing workspace picture once, and once more when
// the file watch is installed. Leaving them to the watch read none while no watch ran.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useEditorExternalWatch } from '@/hooks/useEditorExternalWatch'
import { retainNativeChatHostOutage } from '@/runtime/native-chat/status/native-chat-host-outage-latch'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { blobUrlCache, resetLocalImageCacheState } from './local-image-src-cache'
import { readLocalImagePreview } from './local-image-src-reader'
import { useLocalImageSrc } from './useLocalImageSrc'

vi.mock('./local-image-src-reader', () => ({ readLocalImagePreview: vi.fn() }))

const initial = useAppStore.getState()
const status: RuntimeStatus = {
  runtimeId: 'r',
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}
let connected = true
let refuseNext = false
let installWatch: (() => void)[] = []

function setConnected(next: boolean): void {
  connected = next
  useAppStore
    .getState()
    .setRuntimeEnvironmentStatus(
      'env-1',
      { status: next ? status : null, checkedAt: 1 },
      { suppressDisconnectToast: true }
    )
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(50))

beforeEach(() => {
  vi.useFakeTimers()
  installWatch = []
  vi.mocked(readLocalImagePreview).mockImplementation(async (path) => {
    const refused = refuseNext
    refuseNext = false
    if (refused || !connected || path.endsWith('/gone.png')) {
      throw new Error('unavailable')
    }
    return { content: 'AAAA', isBinary: true, mimeType: 'image/png' }
  })
  Object.assign(window, {
    api: {
      ...window.api,
      fs: { ...window.api?.fs, onFsChanged: () => () => {}, onFileChanged: () => () => {} },
      runtimeEnvironments: {
        ...window.api?.runtimeEnvironments,
        subscribe: async (
          _args: unknown,
          { onResponse }: { onResponse: (response: unknown) => void }
        ) => {
          installWatch.push(() =>
            onResponse({
              id: '1',
              ok: true,
              result: { type: 'ready', subscriptionId: 's1' },
              _meta: { runtimeId: 'r' }
            })
          )
          return { unsubscribe: () => {} }
        }
      }
    }
  })
})

afterEach(() => {
  cleanup()
  resetLocalImageCacheState()
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

it.each([
  { name: 'without a file watch', rightSidebarOpen: false, streams: 0, reads: 30 },
  { name: 'with a file watch', rightSidebarOpen: true, streams: 2, reads: 60 },
  {
    name: 'with a file watch after one refused reread',
    rightSidebarOpen: true,
    streams: 2,
    reads: 60,
    refused: true
  }
])(
  'brings 30 missing workspace pictures back $name',
  async ({ rightSidebarOpen, streams, reads, refused = false }) => {
    const worktree = makeWorktree({
      id: 'R::app',
      repoId: 'R',
      path: '/work/app',
      hostId: 'runtime:env-1',
      runtimeOwnerEnvironmentId: 'env-1'
    })
    useAppStore.setState({
      repos: [
        {
          id: 'R',
          path: '/src',
          displayName: 'R',
          badgeColor: '#000',
          addedAt: 0,
          executionHostId: 'runtime:env-1'
        }
      ],
      worktreesByRepo: { R: [worktree] },
      activeWorktreeId: worktree.id,
      rightSidebarOpen,
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files'
    })
    setConnected(true)
    const release = retainNativeChatHostOutage('env-1')
    renderHook(() => useEditorExternalWatch())
    await settle()
    installWatch[0]?.()
    setConnected(false)
    const context = {
      target: { kind: 'environment', environmentId: 'env-1' } as const,
      worktreeId: worktree.id,
      worktreePath: worktree.path
    }
    const access = { kind: 'chat-image' } as const
    const names = [...Array.from({ length: 29 }, (_, index) => `${index}.png`), 'gone.png']
    for (const name of names) {
      renderHook(() =>
        useLocalImageSrc(`/work/app/${name}`, '/work/app/chat.md', null, context, access)
      )
    }
    await settle()
    expect(blobUrlCache.size).toBe(0)
    vi.mocked(readLocalImagePreview).mockClear()

    refuseNext = refused
    act(() => setConnected(true))
    await settle()
    // The host installs its watch only after the pictures have arrived.
    act(() => installWatch[1]?.())
    await settle()

    expect(installWatch).toHaveLength(streams)
    expect(blobUrlCache.size).toBe(29)
    expect(readLocalImagePreview).toHaveBeenCalledTimes(reads)
    release()
  }
)
