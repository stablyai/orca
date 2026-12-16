import { expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  queueAcceptedWebSessionTerminalSnapshot,
  subscribeAcceptedWebSessionTerminalHandle,
  type WebSessionTerminalHandleUpdate
} from './web-session-terminal-handle-events'

it.each([1, 50])(
  'walks 50 surfaces once for 50 waiting panes with %i distinct parent IDs',
  async (hostCount) => {
    const count = 50
    let typeReads = 0
    let leafReads = 0
    const tabs = Array.from({ length: count }, (_, index) => ({
      get type() {
        typeReads += 1
        return 'terminal' as const
      },
      id: `surface-${index}`,
      parentTabId: `host-tab-${index % hostCount}`,
      get leafId() {
        leafReads += 1
        return `pane:${index}`
      },
      title: 'Terminal',
      isActive: index === 0,
      status: 'ready' as const,
      terminal: `terminal-${index}`,
      incarnationId: `inc-${index}`
    }))
    const snapshot: RuntimeMobileSessionTabsResult = {
      worktree: 'wt-1',
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: tabs[0].id,
      activeTabType: 'terminal',
      tabs
    }
    const updates: WebSessionTerminalHandleUpdate[] = []
    const unsubscribes = tabs.map((tab, index) =>
      subscribeAcceptedWebSessionTerminalHandle(
        {
          environmentId: 'env-1',
          worktreeId: 'wt-1',
          hostTabId: tab.parentTabId,
          leafId: `pane:${index}`
        },
        (update) => {
          updates[index] = update
        }
      )
    )

    queueAcceptedWebSessionTerminalSnapshot(snapshot, 'env-1')
    await Promise.resolve()
    unsubscribes.forEach((unsubscribe) => unsubscribe())

    expect(typeReads).toBe(count)
    expect(leafReads).toBeLessThanOrEqual(2 * count)
    expect(updates).toEqual(
      tabs.map((_, index) => ({
        surfacePresent: true,
        terminalHandle: `terminal-${index}`,
        incarnationId: `inc-${index}`
      }))
    )
  }
)
