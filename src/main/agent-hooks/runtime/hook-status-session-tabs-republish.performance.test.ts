// Perf contract for #45032: a completion-stamp-only release must not reconcile a workspace's session tabs,
// and must not deliver with no client, while a client still gets one frame.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { MobileSessionTabSubscription } from '../../runtime/construction/runtime-identity-state'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { StatusRowMutationListener } from '../server/server-types'
import { installHookStatusSessionTabsRepublish } from './hook-status-session-tabs-republish'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

const WORKTREE_ID = 'wt-target'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

function countedSnapshot(
  tabCount: number,
  onTabRead: () => void
): RuntimeMobileSessionTabsSnapshot {
  const tabs = Array.from({ length: tabCount }, (_, i): RuntimeMobileSessionTerminalTab => {
    const tab = {
      id: `tab-${i}::leaf`,
      parentTabId: `tab-${i}`,
      leafId: 'leaf',
      title: 'Terminal',
      isActive: i === 0
    } as RuntimeMobileSessionTerminalTab
    Object.defineProperty(tab, 'type', {
      enumerable: true,
      get: () => {
        onTabRead()
        return 'terminal'
      }
    })
    return tab
  })
  return {
    worktree: WORKTREE_ID,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: tabs[0].id,
    activeTabType: 'terminal',
    tabs
  }
}

function harness(tabCount: number, clients: number) {
  const runtime = new OrcaRuntimeService(null)
  let tabReads = 0
  runtime.mobileSessionTabsByWorktree.set(
    WORKTREE_ID,
    countedSnapshot(tabCount, () => tabReads++)
  )
  const frames = vi.fn()
  const listeners = (
    runtime as unknown as { mobileSessionTabListeners: Set<MobileSessionTabSubscription> }
  ).mobileSessionTabListeners
  for (let i = 0; i < clients; i++) {
    listeners.add({ listener: frames, acceptsWorktree: () => true })
  }
  let mutate: StatusRowMutationListener = () => {}
  installHookStatusSessionTabsRepublish(
    {
      subscribeStatusRowMutations: (listener) => {
        mutate = listener
        return () => {}
      },
      subscribeStatusFreshness: () => () => {}
    },
    () => runtime
  )
  const identity = { paneKey: 'tab-0:leaf', worktreeId: WORKTREE_ID }
  const setupReads = tabReads
  return {
    release: () => mutate({ before: identity, after: identity, turnCompletionOnly: true }),
    version: () => runtime.mobileSessionTabsByWorktree.get(WORKTREE_ID)!.snapshotVersion,
    tabReads: () => tabReads - setupReads,
    frames
  }
}

describe('session tabs republish work for a stamp-only release', () => {
  it.each([300, 3_000])(
    'reads none of %i tabs and delivers nothing with no client',
    async (tabCount) => {
      const { release, version, tabReads, frames } = harness(tabCount, 0)
      release()
      expect(tabReads()).toBe(0)
      expect(version()).toBe(2)
      await vi.runAllTimersAsync()
      expect(tabReads()).toBe(0)
      expect(frames).toHaveBeenCalledTimes(0)
    }
  )

  it.each([300, 3_000])(
    'reconciles none of %i tabs and delivers one frame to a client',
    async (tabCount) => {
      const { release, version, tabReads, frames } = harness(tabCount, 1)
      release()
      expect(tabReads()).toBe(0)
      expect(version()).toBe(2)
      await vi.runAllTimersAsync()
      expect(frames).toHaveBeenCalledTimes(1)
    }
  )
})
