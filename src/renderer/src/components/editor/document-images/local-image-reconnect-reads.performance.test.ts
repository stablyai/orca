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
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import {
  blobUrlCache,
  inFlightBlobUrlLoads,
  resetLocalImageCacheState
} from './local-image-src-cache'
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

async function settle(): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(50))
  for (let pass = 0; pass < 64 && inFlightBlobUrlLoads.size > 0; pass += 1) {
    await act(() => Promise.allSettled(inFlightBlobUrlLoads.values()))
    await act(() => vi.advanceTimersByTimeAsync(0))
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  installWatch = []
  refuseNext = false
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
  {
    name: 'without a file watch',
    rightSidebarOpen: false,
    streams: 0,
    readsAt30: 30,
    readsAt300: 300
  },
  {
    name: 'with a file watch',
    rightSidebarOpen: true,
    streams: 2,
    readsAt30: 60,
    readsAt300: 600
  },
  {
    name: 'with a file watch after one refused reread',
    rightSidebarOpen: true,
    streams: 2,
    readsAt30: 60,
    readsAt300: 600,
    refused: true
  }
])(
  'brings 30 and 300 missing workspace pictures back $name',
  async ({ rightSidebarOpen, streams, readsAt30, readsAt300, refused = false }) => {
    const io = countIo()
    try {
      vi.mocked(readLocalImagePreview).mockImplementation(
        io.wrap('rpc', async (path) => {
          const isRefused = refuseNext
          refuseNext = false
          if (isRefused || !connected || path.endsWith('/gone.png')) {
            throw new Error('unavailable')
          }
          return { content: 'AAAA', isBinary: true, mimeType: 'image/png' }
        })
      )
      await expectIoAtScale(
        async (size) => {
          installWatch = []
          refuseNext = false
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
          const names = [
            ...Array.from({ length: size - 1 }, (_, index) => `${index}.png`),
            'gone.png'
          ]
          for (const name of names) {
            renderHook(() =>
              useLocalImageSrc(`/work/app/${name}`, '/work/app/chat.md', null, context, access)
            )
          }
          await settle()
          expect(blobUrlCache.size).toBe(0)
          return release
        },
        async (_release, size) => {
          refuseNext = refused
          act(() => setConnected(true))
          await settle()
          // The host installs its watch only after the pictures have arrived.
          act(() => installWatch[1]?.())
          await settle()

          expect(installWatch).toHaveLength(streams)
          expect(blobUrlCache.size).toBe(size - 1)
        },
        {
          n: 30,
          ceiling: (size) => ({
            fs: 0,
            rpc: size === 30 ? readsAt30 : readsAt300,
            sql: 0
          }),
          io,
          cleanup: (release) => {
            release()
            cleanup()
            resetLocalImageCacheState()
            vi.clearAllTimers()
            useAppStore.setState(initial, true)
          }
        }
      )
    } finally {
      io.restore()
    }
  }
)
