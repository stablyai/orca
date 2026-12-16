import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const electron = vi.hoisted((): { focused: unknown } => ({ focused: null }))

vi.mock('electron', () => ({
  BrowserWindow: {
    getFocusedWindow: () => electron.focused
  }
}))

import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../../window/app-window-registry'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setMigrationUnsupportedPtyListener } from '../../agent-hooks/observations/migration-unsupported-pty-state'
import { setWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import {
  clearClosedMainWorkingBaselineForPane,
  installMainWindowAgentStatusListeners,
  resetClosedMainEffectDelegateForTests,
  sendAgentStatusToFullWindows
} from './main-window-agent-status'

let nextWebContentsId = 500

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  readonly sent: [string, Record<string, unknown>][] = []
  isDestroyed = (): boolean => this.destroyed
  send = (channel: string, payload: Record<string, unknown>): void => {
    this.sent.push([channel, payload])
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  focus(): void {
    this.focused = true
    electron.focused = this
    this.emit('focus')
  }
  close(): void {
    this.destroyed = true
    this.focused = false
    if (electron.focused === this) {
      electron.focused = null
    }
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function open(kind: AppWindowKind, windowKey?: string): FakeWindow {
  const window = new FakeWindow()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the FakeWindow surface used by the registry
  registerAppWindow(window as unknown as BrowserWindow, { kind, restore: 'none', windowKey })
  return window
}

describe('closed-main agent status effect delegation (D10 / F4)', () => {
  beforeEach(() => {
    electron.focused = null
    resetAppWindowRegistryForTests()
    resetClosedMainEffectDelegateForTests()
    setWindowOwnershipReader({
      ownerOf: () => MAIN_WINDOW_KEY,
      claimsSnapshot: () => ({ claims: [], ownerByWorkspace: {} }),
      hasNonMainOwners: () => false
    })
  })

  it('relays the message clock independently of the receipt and state clocks', () => {
    const main = open('main', 'main')
    const setListener = vi.spyOn(agentHookServer, 'setListener').mockImplementation(() => {})
    try {
      installMainWindowAgentStatusListeners({ onRecordAgentState: () => {} })
      setListener.mock.calls.at(-1)?.[0]?.({
        paneKey: 'tab:leaf',
        connectionId: null,
        payload: { state: 'working', prompt: 'Question', agentType: 'claude' },
        latestMessageAt: 42,
        receivedAt: 80,
        stateStartedAt: 60
      })
      expect(
        main.webContents.sent.find(([channel]) => channel === 'agentStatus:set')?.[1]
      ).toMatchObject({
        latestMessageAt: 42,
        receivedAt: 80,
        stateStartedAt: 60
      })
    } finally {
      setListener.mockRestore()
      agentHookServer.setPaneStatusClearListener(null)
      setMigrationUnsupportedPtyListener(null)
    }
  })

  it('pins one pop-out delegate across focus changes while main is closed and clears the pin when main reopens', () => {
    const popoutA = open('workspace', 'win-a')
    const popoutB = open('workspace', 'win-b')
    popoutA.focus()

    sendAgentStatusToFullWindows({ state: 'working', paneKey: 't1:l1' }, 'repo::/a', null)

    // Pop-out A is pinned as the closed-main delegate with ownerWindowClosed: true; B is observeOnly.
    expect(popoutA.webContents.sent).toEqual([
      ['agentStatus:set', { state: 'working', paneKey: 't1:l1', ownerWindowClosed: true }]
    ])
    expect(popoutB.webContents.sent).toEqual([
      ['agentStatus:set', { state: 'working', paneKey: 't1:l1', observeOnly: true }]
    ])

    // Focus moves to pop-out B before the agent finishes: done still lands on pinned pop-out A.
    popoutB.focus()
    sendAgentStatusToFullWindows({ state: 'done', paneKey: 't1:l1' }, 'repo::/a', null)

    expect(popoutA.webContents.sent.at(-1)).toEqual([
      'agentStatus:set',
      { state: 'done', paneKey: 't1:l1', ownerWindowClosed: true }
    ])
    expect(popoutB.webContents.sent.at(-1)).toEqual([
      'agentStatus:set',
      { state: 'done', paneKey: 't1:l1', observeOnly: true }
    ])

    // If the pinned delegate closes while main is still closed, delegation fails over to pop-out B.
    popoutA.close()
    sendAgentStatusToFullWindows({ state: 'working', paneKey: 't1:l1' }, 'repo::/a', null)
    expect(popoutB.webContents.sent.at(-1)).toEqual([
      'agentStatus:set',
      { state: 'working', paneKey: 't1:l1', ownerWindowClosed: true }
    ])

    // Once main reopens, main receives the normal effect copy and pop-out B returns to observeOnly.
    const main = open('main', 'main')
    sendAgentStatusToFullWindows({ state: 'done', paneKey: 't1:l1' }, 'repo::/a', null)
    expect(main.webContents.sent).toEqual([
      ['agentStatus:set', { state: 'done', paneKey: 't1:l1' }]
    ])
    expect(popoutB.webContents.sent.at(-1)).toEqual([
      'agentStatus:set',
      { state: 'done', paneKey: 't1:l1', observeOnly: true }
    ])
  })

  it('seeds a newly pinned delegate with active main working baseline when main closes mid-turn (F4)', () => {
    const main = open('main', 'main')
    const popout = open('workspace', 'win-a')

    // Agent starts working while main is open: main owns effects, pop-out only observes.
    sendAgentStatusToFullWindows(
      { state: 'working', paneKey: 't1:l1', receivedAt: 1000, agentType: 'claude' },
      'repo::/a',
      null
    )
    expect(main.webContents.sent).toEqual([
      [
        'agentStatus:set',
        { state: 'working', paneKey: 't1:l1', receivedAt: 1000, agentType: 'claude' }
      ]
    ])
    expect(popout.webContents.sent).toEqual([
      [
        'agentStatus:set',
        {
          state: 'working',
          paneKey: 't1:l1',
          receivedAt: 1000,
          agentType: 'claude',
          observeOnly: true
        }
      ]
    ])

    // User closes main mid-turn, then the agent finishes.
    main.close()
    popout.webContents.sent.length = 0
    sendAgentStatusToFullWindows(
      { state: 'done', paneKey: 't1:l1', receivedAt: 2000, agentType: 'claude' },
      'repo::/a',
      null
    )

    // Pop-out receives the cached working baseline with ownerWindowClosed: true before done.
    expect(popout.webContents.sent).toEqual([
      [
        'agentStatus:set',
        {
          state: 'working',
          paneKey: 't1:l1',
          receivedAt: 1000,
          agentType: 'claude',
          ownerWindowClosed: true
        }
      ],
      [
        'agentStatus:set',
        {
          state: 'done',
          paneKey: 't1:l1',
          receivedAt: 2000,
          agentType: 'claude',
          ownerWindowClosed: true
        }
      ]
    ])

    // Clearing a pane's status before a stray done prevents stale baseline seeding.
    sendAgentStatusToFullWindows(
      { state: 'working', paneKey: 't2:l1', receivedAt: 3000, agentType: 'claude' },
      'repo::/a',
      null
    )
    clearClosedMainWorkingBaselineForPane('t2:l1')
    popout.webContents.sent.length = 0
    sendAgentStatusToFullWindows(
      { state: 'done', paneKey: 't2:l1', receivedAt: 4000, agentType: 'claude' },
      'repo::/a',
      null
    )
    expect(popout.webContents.sent).toEqual([
      [
        'agentStatus:set',
        {
          state: 'done',
          paneKey: 't2:l1',
          receivedAt: 4000,
          agentType: 'claude',
          ownerWindowClosed: true
        }
      ]
    ])
  })
})
