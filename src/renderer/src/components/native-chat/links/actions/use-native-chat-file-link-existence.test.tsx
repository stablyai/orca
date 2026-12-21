// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  useNativeChatTabFileLinkExistence,
  useRecheckNativeChatFileLinksWhenSettled
} from './use-native-chat-file-link-existence'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn()
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn(async () => true),
  runtimeEnvironmentSupportsCapabilities: vi.fn(async () => [true])
}))

vi.mock('./use-native-chat-file-link-context', () => ({
  useNativeChatFileLinkContext: () => ({
    worktreeId: 'folder:fw-remote',
    worktreePath: '/home/dev/.local/share/orca/bots/helper',
    runtimeEnvironmentId: 'env-remote',
    sourceTabId: 'tab-1'
  })
}))

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
  await new Promise((r) => setTimeout(r, 0))
}

const initialState = useAppStore.getState()

function linkFor(text: string) {
  const [link] = extractTerminalFileLinks(text)
  expect(link?.pathText).toBe(text)
  return link!
}

describe('useNativeChatTabFileLinkExistence hidden-tab gating', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    replaceRuntimeEnvironmentRevisions([{ id: 'env-remote', createdAt: 1, pairingRevision: 1 }])
    vi.mocked(callRuntimeRpc).mockResolvedValue([{ exists: true }])
    useAppStore.setState({
      ...initialState,
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-remote',
          name: 'Remote Bot',
          folderPath: '/home/dev/.local/share/orca/bots/helper',
          executionHostId: 'runtime:env-remote'
        })
      ]
    })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialState)
  })

  it('defers turn-end and host-return rechecks while hidden and flushes 1 coalesced recheck when visible', async () => {
    const { result, rerender } = renderHook(
      ({ isVisible, isWorking }: { isVisible: boolean; isWorking: boolean }) => {
        const existence = useNativeChatTabFileLinkExistence('tab-1', isVisible)
        useRecheckNativeChatFileLinksWhenSettled(existence, isWorking)
        return existence
      },
      { initialProps: { isVisible: true, isWorking: false } }
    )

    const existence = result.current!
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})
    try {
      watcher.getSnapshot().check(linkFor('/home/dev/reports/preview.html'))
      await flush()
      expect(callRuntimeRpc).toHaveBeenCalledTimes(1)

      // Hide the tab, then end two turns and bump host revision while hidden: 0 RPCs should fire.
      rerender({ isVisible: false, isWorking: true })
      rerender({ isVisible: false, isWorking: false })
      rerender({ isVisible: false, isWorking: true })
      rerender({ isVisible: false, isWorking: false })
      act(() => {
        replaceRuntimeEnvironmentRevisions([{ id: 'env-remote', createdAt: 1, pairingRevision: 2 }])
      })
      await flush()
      expect(callRuntimeRpc).toHaveBeenCalledTimes(1)

      // Flip back to visible: exactly 1 coalesced recheck fires.
      rerender({ isVisible: true, isWorking: false })
      await flush()
      expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
    }
  })
})
