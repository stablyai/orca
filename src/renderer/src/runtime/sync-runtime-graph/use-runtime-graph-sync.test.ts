// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeRendererSyncWindowGraph } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useAppStore } from '@/store/index'
import { makeStructuredChatTab, makeTabGroup } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useRuntimeGraphSync } from './use-runtime-graph-sync'

const WORKSPACE = 'repo::/srv/repo'
const HOST = 'runtime:env-1'
const ROW = makeWorktree({ id: WORKSPACE, repoId: 'repo', hostId: HOST, path: '/srv/repo' })
const originalApi = window.api

let published: RuntimeRendererSyncWindowGraph | undefined

function openChat(sessionId: string): void {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [WORKSPACE]: [
        makeStructuredChatTab({
          id: 'tab-1',
          worktreeId: WORKSPACE,
          entityId: sessionId,
          executionHostId: HOST
        })
      ]
    },
    groupsByWorktree: {
      [WORKSPACE]: [
        makeTabGroup({
          id: 'g',
          worktreeId: WORKSPACE,
          activeTabId: 'tab-1',
          tabOrder: ['tab-1']
        })
      ]
    },
    activeGroupIdByWorktree: { [WORKSPACE]: 'g' }
  })
}

function deliverPin(sessionId: string, launchDirectory: string): void {
  useAppStore
    .getState()
    .applyStructuredChatCompanionWrites([
      { kind: 'launch-directory', tabId: 'tab-1', sessionId, launchDirectory }
    ])
}

/** The folder main holds once every graph this step caused has been sent. */
async function folderAfter(step: () => void): Promise<string | null | undefined> {
  await act(async () => {
    step()
    await vi.advanceTimersByTimeAsync(1_000)
  })
  return published?.activeSessionFoldersByWorkspace?.[WORKSPACE]
}

function folderOnceMounted(): Promise<string | null | undefined> {
  renderHook(() => useRuntimeGraphSync())
  return folderAfter(() => {})
}

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ workspaceSessionReady: true })
  Reflect.set(window, 'api', {
    runtime: {
      syncWindowGraph: async (graph: RuntimeRendererSyncWindowGraph) => {
        published = graph
        return {}
      },
      syncAgentStatus: async () => ({ accepted: true })
    }
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  Reflect.set(window, 'api', originalApi)
  published = undefined
  vi.useRealTimers()
})

it('republishes the chat folder when its pin lands after the tab, also once the tab is rebound', async () => {
  useAppStore.setState({ worktreesByRepo: { repo: [ROW] } })
  openChat('chat-1')
  expect(await folderOnceMounted()).toBe('/srv/repo')

  expect(await folderAfter(() => deliverPin('chat-1', '/srv/repo/src/chat'))).toBe(
    '/srv/repo/src/chat'
  )
  expect(await folderAfter(() => openChat('chat-2'))).toBe('/srv/repo')
  expect(await folderAfter(() => deliverPin('chat-2', '/srv/repo/docs'))).toBe('/srv/repo/docs')

  expect(await folderAfter(() => openChat('chat-3'))).toBe('/srv/repo')
  expect(await folderAfter(() => deliverPin('chat-3', '/srv/repo/docs'))).toBe('/srv/repo/docs')
})

it('publishes the chat folder once a late worktree row gives the workspace its path', async () => {
  openChat('chat-1')
  expect(await folderOnceMounted()).toBeUndefined()
  expect(published?.activeSessionIdsByWorkspace).toEqual({ [WORKSPACE]: 'chat-1' })
  expect(published?.activeSessionHostsByWorkspace).toEqual({ [WORKSPACE]: HOST })

  expect(await folderAfter(() => useAppStore.setState({ worktreesByRepo: { repo: [ROW] } }))).toBe(
    '/srv/repo'
  )
})

it('keeps the published graph when a worktree row changes without moving the chat folder', async () => {
  useAppStore.setState({ worktreesByRepo: { repo: [ROW] } })
  openChat('chat-1')
  expect(await folderOnceMounted()).toBe('/srv/repo')
  const before = published

  await folderAfter(() =>
    useAppStore.setState({ worktreesByRepo: { repo: [{ ...ROW, displayName: 'renamed' }] } })
  )
  expect(published).toBe(before)
})
