import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../../../shared/terminal/daemon/newer-daemon-hold'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { HeldPaneReopenOutcome } from '../../session-restore/newer-daemon/newer-daemon-hold-state'

const mocks = vi.hoisted(() => {
  const layoutApplyCalls: { worktreeId: string; command: unknown }[] = []
  const heldCallbacks: { ptyId: string; reconnect: () => Promise<HeldPaneReopenOutcome> }[] = []
  const storeState = {
    terminalLayoutsByTabId: {} as Record<string, { ptyIdsByLeafId?: Record<string, string> }>,
    terminalPaneStartsByPaneKey: {} as Record<string, { status: string; reason?: string }>
  }
  return { layoutApplyCalls, heldCallbacks, storeState }
})

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => mocks.storeState,
    subscribe: () => () => {}
  }
}))

vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (
    _state: unknown,
    worktreeId: string,
    command: unknown,
    handlers: { apply?: () => void }
  ) => {
    mocks.layoutApplyCalls.push({ worktreeId, command })
    handlers.apply?.()
    return true
  }
}))

vi.mock('../spawn/newer-daemon-hold-pane', () => ({
  holdForNewerDaemon: (
    _session: unknown,
    ptyId: string,
    reconnect: () => Promise<HeldPaneReopenOutcome>
  ) => {
    mocks.heldCallbacks.push({ ptyId, reconnect })
  }
}))

import { onPaneAttachMiss } from './main-pane-attach-miss'

const TAB_ID = 'tab-held-1'
const LEAF_ID = '77777777-7777-4777-8777-777777777777'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

function makeSession(): ConnectPanePtySession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onPaneAttachMiss reads only pane, deps, cacheKey, disposed, waitTeardowns, and reportError.
  return {
    pane: { id: 1, leafId: LEAF_ID },
    deps: {
      tabId: TAB_ID,
      worktreeId: 'wt-held',
      isVisibleRef: { current: true },
      restoredPtyIdByLeafId: {}
    },
    cacheKey: PANE_KEY,
    disposed: false,
    waitTeardowns: [],
    reportError: vi.fn()
  } as unknown as ConnectPanePtySession
}

describe('held-pane Reopen on a main-started pane', () => {
  beforeEach(() => {
    mocks.layoutApplyCalls.length = 0
    mocks.heldCallbacks.length = 0
    mocks.storeState.terminalLayoutsByTabId = {
      [TAB_ID]: { ptyIdsByLeafId: { [LEAF_ID]: 'pty-held-old' } }
    }
    mocks.storeState.terminalPaneStartsByPaneKey = {}
  })

  it('asks main to start or restart the pane before re-attaching when Reopen releases the hold', async () => {
    const order: string[] = []
    const reattach = vi.fn(async () => {
      order.push('reattach')
      return true
    })
    const session = makeSession()

    onPaneAttachMiss(session, { state: 'held', reason: NEWER_DAEMON_HOLD_ERROR }, reattach)

    expect(mocks.heldCallbacks).toHaveLength(1)
    expect(mocks.heldCallbacks[0]!.ptyId).toBe('pty-held-old')

    const outcome = await mocks.heldCallbacks[0]!.reconnect()

    expect(mocks.layoutApplyCalls).toEqual([
      {
        worktreeId: 'wt-held',
        command: expect.objectContaining({
          type: expect.stringMatching(/^(startPane|restartPane)$/),
          tabId: TAB_ID,
          paneKey: PANE_KEY
        })
      }
    ])
    expect(reattach).toHaveBeenCalledTimes(1)
    expect(outcome.reopened).toBe(true)
  })
})
