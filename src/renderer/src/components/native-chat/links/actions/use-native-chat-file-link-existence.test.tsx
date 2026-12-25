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

const fileLinkContext = {
  worktreeId: 'folder:fw-remote',
  worktreePath: '/home/dev/.local/share/orca/bots/helper',
  runtimeEnvironmentId: 'env-remote',
  sourceTabId: 'tab-1'
}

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

  it('keeps the last file answer while hidden and refreshes it when the host returns and the chat resumes', async () => {
    const { result, rerender } = renderHook(
      ({ isVisible, isWorking }: { isVisible: boolean; isWorking: boolean }) => {
        const existence = useNativeChatTabFileLinkExistence(fileLinkContext, isVisible)
        useRecheckNativeChatFileLinksWhenSettled(existence, isWorking)
        return existence
      },
      { initialProps: { isVisible: true, isWorking: false } }
    )

    const existence = result.current!
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})
    try {
      const link = linkFor('/home/dev/reports/preview.html')
      watcher.getSnapshot().check(link)
      await flush()
      expect(watcher.getSnapshot().peek(link)).toBe(true)

      vi.mocked(callRuntimeRpc).mockResolvedValue([{ exists: false }])
      rerender({ isVisible: false, isWorking: true })
      rerender({ isVisible: false, isWorking: false })
      rerender({ isVisible: false, isWorking: true })
      rerender({ isVisible: false, isWorking: false })
      act(() => {
        replaceRuntimeEnvironmentRevisions([{ id: 'env-remote', createdAt: 1, pairingRevision: 2 }])
      })
      await flush()
      expect(watcher.getSnapshot().peek(link)).toBe(true)

      rerender({ isVisible: true, isWorking: false })
      await flush()
      expect(watcher.getSnapshot().peek(link)).toBe(false)
    } finally {
      unsubscribe()
    }
  })
})
