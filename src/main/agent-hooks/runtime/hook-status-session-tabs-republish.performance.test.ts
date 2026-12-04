// Perf contract for #45032: a completion-stamp-only release builds no session-tabs frame for a workspace no client
// watches, while a client watching it still gets one frame and a chat-only inventory gets none.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { MobileSessionTabSubscription } from '../../runtime/construction/mobile-session-tab-subscription'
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
    change: () => mutate({ before: identity, after: identity }),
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
    'delivers one frame of %i tabs to a client watching the workspace, none to a chat-only one',
    async (tabCount) => {
      const { release, change, frames, chatFrames } = harness(tabCount, RELEASED)
      release()
      await vi.runAllTimersAsync()
      expect(frames).toHaveBeenCalledTimes(1)
      expect(chatFrames).toHaveBeenCalledTimes(0)

      change()
      await vi.runAllTimersAsync()
      expect(frames).toHaveBeenCalledTimes(2)
      expect(chatFrames).toHaveBeenCalledTimes(1)
    }
  )

  it('never suppresses an in-flight full chat frame when a stamp-only release overtakes it', async () => {
    const { runtime, release, change, frames, chatFrames } = harness(300, RELEASED)
    let resumePreparation!: () => void
    const preparationGate = new Promise<void>((resolve) => {
      resumePreparation = resolve
    })
    const senders =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam to hold async sender preparation mid-flight
      (
        runtime as unknown as {
          agentProjections: {
            senders: { withPreparedPublication: <T>(run: () => T) => Promise<T> }
          }
        }
      ).agentProjections.senders
    const origPrepare = senders.withPreparedPublication.bind(senders)
    let holdOnce = true
    vi.spyOn(senders, 'withPreparedPublication').mockImplementation(async (run) => {
      if (holdOnce) {
        holdOnce = false
        await preparationGate
      }
      return origPrepare(run)
    })

    // Full change flushes into async sender preparation.
    change()
    vi.advanceTimersToNextTimer()
    await Promise.resolve()
    expect(chatFrames).toHaveBeenCalledTimes(0)

    // A stamp-only release arrives while that full delivery is in flight and bumps deliverySource.
    release()
    resumePreparation()
    await vi.runAllTimersAsync()
    expect(chatFrames).toHaveBeenCalledTimes(1)
    expect(frames).toHaveBeenCalledTimes(1)

    // Once settled, a subsequent isolated stamp-only release skips the chat-only listener again.
    release()
    await vi.runAllTimersAsync()
    expect(chatFrames).toHaveBeenCalledTimes(1)
    expect(frames).toHaveBeenCalledTimes(2)
  })
})
