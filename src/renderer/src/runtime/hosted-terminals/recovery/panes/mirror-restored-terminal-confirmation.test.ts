import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  confirmMirrorRestoredTerminal,
  mirrorRestoredLeavesClosedOnHost,
  mirrorRestoredPaneAwaitsConfirmation,
  mirrorRestoredPaneNeedsHostRead,
  mirrorRestoredTerminalAwaitsConfirmation,
  waitForMirrorRestoredTabOutcome
} from './mirror-restored-terminal-confirmation'

const store = vi.hoisted((): { state: unknown } => ({ state: null }))
vi.mock('../../../../store/index', () => ({ useAppStore: { getState: () => store.state } }))
const pairing = vi.hoisted(() => ({ revision: 1 }))
vi.mock('../../../rpc/environment-revisions/runtime-environment-revision', () => ({
  getRuntimeEnvironmentRevision: () => pairing.revision
}))

const env = 'env-1'
const worktree = 'repo::/w'
const closeTab = vi.fn()

function restore(tabIds: string[], splitTabId?: string): void {
  store.state = {
    tabsByWorktree: {
      [worktree]: tabIds.map((id) => ({ id, createdAt: 0, ptyId: null }))
    },
    terminalLayoutsByTabId: Object.fromEntries(
      tabIds.map((id) => [
        id,
        {
          root:
            id === splitTabId
              ? {
                  type: 'split',
                  direction: 'vertical',
                  first: { type: 'leaf', leafId: `${id}-leaf` },
                  second: { type: 'leaf', leafId: `${id}-closed` }
                }
              : { type: 'leaf', leafId: `${id}-leaf` },
          ptyIdsByLeafId: {}
        }
      ])
    ),
    closeTab
  }
}

function listedLeaf(tabId: string) {
  const hostTabId = tabId.replace('web-terminal-', '')
  return {
    type: 'terminal' as const,
    id: `${hostTabId}:leaf`,
    title: 'Terminal',
    parentTabId: hostTabId,
    leafId: `${tabId}-leaf`,
    isActive: true,
    status: 'ready' as const,
    terminal: 'term_a'
  }
}

function hostFrame(tabs: RuntimeMobileSessionTabsResult['tabs']): RuntimeMobileSessionTabsResult {
  return {
    worktree,
    publicationEpoch: 'published:e1',
    snapshotVersion: 2,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs
  }
}

function confirm(tabId: string, list: () => Promise<RuntimeMobileSessionTabsResult>) {
  return confirmMirrorRestoredTerminal({
    environmentId: env,
    worktreeId: worktree,
    tabId,
    hostTabId: tabId.replace('web-terminal-', ''),
    leafId: `${tabId}-leaf`,
    listHostTabs: list
  })
}

// Gates that never open lose the user's layout and renames; gates that open on a failed read must still re-check later.
describe('mirror-restored terminal confirmation gates', () => {
  beforeEach(() => {
    closeTab.mockClear()
    pairing.revision = 1
  })

  it('never gates a restored tab whose id the confirmation path cannot settle', () => {
    restore(['plain-tab'])
    expect(mirrorRestoredTerminalAwaitsConfirmation(env, worktree, 'plain-tab')).toBe(false)
    expect(mirrorRestoredPaneAwaitsConfirmation(env, worktree, 'plain-tab', 'plain-tab-leaf')).toBe(
      false
    )
  })

  it('releases the push and report gates when the host gives no verdict, and asks again on the next attach', async () => {
    const tabId = 'web-terminal-failed-list'
    restore([tabId])
    expect(mirrorRestoredTerminalAwaitsConfirmation(env, worktree, tabId)).toBe(true)
    const waiting = waitForMirrorRestoredTabOutcome(env, worktree, tabId)
    await expect(confirm(tabId, () => Promise.reject(new Error('offline')))).resolves.toBe(
      'proceed'
    )
    await expect(waiting).resolves.toBe('released')
    expect(mirrorRestoredTerminalAwaitsConfirmation(env, worktree, tabId)).toBe(false)
    expect(mirrorRestoredPaneAwaitsConfirmation(env, worktree, tabId, `${tabId}-leaf`)).toBe(false)
    expect(mirrorRestoredPaneNeedsHostRead(env, worktree, tabId, `${tabId}-leaf`)).toBe(true)
    await expect(confirm(tabId, async () => hostFrame([]))).resolves.toBe('tab-gone')
  })

  it('holds a pending push until the first host read confirms the tab, then lets it through', async () => {
    const tabId = 'web-terminal-renamed'
    restore([tabId])
    const waiting = waitForMirrorRestoredTabOutcome(env, worktree, tabId)
    await expect(confirm(tabId, async () => hostFrame([listedLeaf(tabId)]))).resolves.toBe(
      'proceed'
    )
    await expect(waiting).resolves.toBe('confirmed')
    expect(mirrorRestoredTerminalAwaitsConfirmation(env, worktree, tabId)).toBe(false)
    expect(closeTab).not.toHaveBeenCalled()
  })

  it('names the sibling leaf the confirming host read did not list as closed on the host', async () => {
    const tabId = 'web-terminal-split'
    restore([tabId], tabId)
    await expect(confirm(tabId, async () => hostFrame([listedLeaf(tabId)]))).resolves.toBe(
      'proceed'
    )
    expect([...mirrorRestoredLeavesClosedOnHost(env, worktree, tabId)]).toEqual([`${tabId}-closed`])
  })

  it('asks the host again after a re-pair, and a read that straddles one gives no verdict', async () => {
    const tabId = 'web-terminal-repaired'
    restore([tabId])
    await expect(confirm(tabId, async () => hostFrame([listedLeaf(tabId)]))).resolves.toBe(
      'proceed'
    )
    pairing.revision = 2
    expect(mirrorRestoredTerminalAwaitsConfirmation(env, worktree, tabId)).toBe(true)
    expect(mirrorRestoredPaneNeedsHostRead(env, worktree, tabId, `${tabId}-leaf`)).toBe(true)
    const straddled = confirm(tabId, async () => {
      pairing.revision = 3
      return hostFrame([])
    })
    await expect(straddled).resolves.toBe('proceed')
    expect(closeTab).not.toHaveBeenCalled()
    expect(mirrorRestoredTerminalAwaitsConfirmation(env, worktree, tabId)).toBe(true)
  })

  it('drops a host-closed tab only while the pairing that proved it closed is still current', async () => {
    vi.useFakeTimers()
    try {
      restore(['web-terminal-repaired-gone', 'web-terminal-gone'])
      await expect(confirm('web-terminal-repaired-gone', async () => hostFrame([]))).resolves.toBe(
        'tab-gone'
      )
      pairing.revision = 2
      await vi.runAllTimersAsync()
      expect(closeTab).not.toHaveBeenCalled()
      await expect(confirm('web-terminal-gone', async () => hostFrame([]))).resolves.toBe(
        'tab-gone'
      )
      await vi.runAllTimersAsync()
      expect(closeTab).toHaveBeenCalledTimes(1)
      expect(closeTab.mock.calls[0][0]).toBe('web-terminal-gone')
    } finally {
      vi.useRealTimers()
    }
  })
})
