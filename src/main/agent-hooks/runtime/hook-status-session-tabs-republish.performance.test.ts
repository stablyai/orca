// Perf contract: a completion-stamp-only release builds no session-tabs frame for a workspace no client
// watches, bounds PTY fallback indexing to O(T + P) when watched, and skips workspace activity rescans.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { MobileSessionTabSubscription } from '../../runtime/construction/mobile-session-tab-subscription'
import { SidebarClock } from '../../runtime/sidebar-inputs/sidebar-clock'
import { WorkspaceActivityFactsProducer } from '../../runtime/sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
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

const RELEASED = 'wt-released'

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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fixture holding only the fields this path reads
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
    worktree: RELEASED,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: tabs[0].id,
    activeTabType: 'terminal',
    tabs
  }
}

function harness(tabCount: number, watched: string) {
  const runtime = new OrcaRuntimeService(null)
  let tabReads = 0
  runtime.mobileSessionTabsByWorktree.set(
    RELEASED,
    countedSnapshot(tabCount, () => tabReads++)
  )
  const frames = vi.fn()
  const chatFrames = vi.fn()
  const listeners =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fixture holding only the fields this path reads
    (runtime as unknown as { mobileSessionTabListeners: Set<MobileSessionTabSubscription> })
      .mobileSessionTabListeners
  listeners.add({ listener: frames, acceptsWorktree: (worktree) => worktree === watched })
  // A chat-only inventory of every workspace shows no terminal rows.
  listeners.add({ listener: chatFrames, scope: 'agent-sessions' })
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
  const identity = { paneKey: 'tab-0:leaf', worktreeId: RELEASED }
  const setupReads = tabReads
  return {
    runtime,
    release: () => mutate({ before: identity, after: identity, turnCompletionOnly: true }),
    tabReads: () => tabReads - setupReads,
    frames,
    chatFrames
  }
}

describe('session tabs work for a stamp-only release', () => {
  it.each([300, 3_000])(
    'reads none of %i tabs when no client watches the workspace’s terminals',
    async (tabCount) => {
      const { release, tabReads, frames, chatFrames } = harness(tabCount, 'wt-other')
      release()
      await vi.runAllTimersAsync()
      expect(tabReads()).toBe(0)
      expect(frames).toHaveBeenCalledTimes(0)
      expect(chatFrames).toHaveBeenCalledTimes(0)
    }
  )

  it.each([300, 3_000])(
    'delivers one frame of %i tabs to a client watching the workspace without quadratic PTY scans',
    async (size) => {
      const { runtime, release, frames } = harness(size, RELEASED)
      let ptyVisits = 0
      const ptysById =
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture seeding tracked PTYs to bound fallback scans
        (runtime as unknown as { ptysById: Map<string, Record<string, unknown>> }).ptysById
      for (let i = 0; i < size; i++) {
        const record: Record<string, unknown> = {
          ptyId: `pty-other-${i}`,
          worktreeId: 'wt-other',
          connected: true
        }
        Object.defineProperty(record, 'tabId', {
          enumerable: true,
          get: () => {
            ptyVisits++
            return `other-tab-${i}`
          }
        })
        ptysById.set(`pty-other-${i}`, record)
      }
      release()
      await vi.runAllTimersAsync()
      expect(frames).toHaveBeenCalledTimes(1)
      // Indexing ptysById once per projection visits each PTY at most twice (index build), never O(T * P).
      expect(ptyVisits).toBeLessThanOrEqual(size * 2)
    }
  )

  it('skips workspace activity pane refreshes on stamp-only mutations', () => {
    let mutate: StatusRowMutationListener = () => {}
    const getStatusSnapshotForPane = vi.fn(() => [])
    const producer = new WorkspaceActivityFactsProducer({
      readSurfaces: () => ({ terminal: null, browser: false, structuredChat: false }),
      resolveTabWorktreeId: () => RELEASED,
      clock: new SidebarClock()
    })
    producer.attachAgentStatusStore({
      getStatusSnapshot: () => [],
      getStatusSnapshotForPane,
      subscribeStatusRowMutations: (listener) => {
        mutate = listener
        return () => {}
      },
      subscribeStatusFreshness: () => () => {}
    })
    const identity = { paneKey: 'tab-0:leaf', worktreeId: RELEASED }
    mutate({ before: identity, after: identity, turnCompletionOnly: true })
    expect(getStatusSnapshotForPane).not.toHaveBeenCalled()
  })
})
