import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import {
  WindowTitleStatusCoordinator,
  classifyAgentPayloadTitleStatus,
  formatWindowTitleWithStatus
} from './window-title-status'

const WS_A = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::wt1')
const WS_B = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-b::wt1')
const WIN_B = 'win-b'

describe('WindowTitleStatusCoordinator (W25)', () => {
  it('routes status glyphs per window via ownerOf and moves them on ownership transfers', () => {
    const ownerMap = new Map<WorkspaceIdentity, string>([[WS_B, WIN_B]])
    const titles = new Map<string, string>()
    let setTitleCalls = 0

    const coordinator = new WindowTitleStatusCoordinator({
      ownerOf: (ws) => ownerMap.get(ws) ?? MAIN_WINDOW_KEY,
      listFullWindowKeys: () => [MAIN_WINDOW_KEY, WIN_B],
      getBaseTitle: (key) => (key === MAIN_WINDOW_KEY ? 'Orca' : 'acme-api — Orca'),
      setWindowTitle: (key, title) => {
        setTitleCalls += 1
        titles.set(key, title)
      }
    })

    coordinator.syncAllWindowTitles()
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('Orca')
    expect(titles.get(WIN_B)).toBe('acme-api — Orca')

    // Working pane in WIN_B prefixes only WIN_B
    const callsBeforeWorking = setTitleCalls
    coordinator.recordPaneStatus('pane-b1', WS_B, 'working')
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('Orca')
    expect(titles.get(WIN_B)).toBe('◌ acme-api — Orca')
    expect(setTitleCalls).toBe(callsBeforeWorking + 1)

    // Repeated working pings on the same pane are an O(1) no-op
    coordinator.recordPaneStatus('pane-b1', WS_B, 'working')
    expect(setTitleCalls).toBe(callsBeforeWorking + 1)

    // Attention outranks working
    coordinator.recordPaneStatus('pane-b2', WS_B, 'attention')
    expect(titles.get(WIN_B)).toBe('● acme-api — Orca')

    // Moving WS_B back to main transfers the attention glyph to main and clears WIN_B
    ownerMap.delete(WS_B)
    coordinator.syncAllWindowTitles()
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('● Orca')
    expect(titles.get(WIN_B)).toBe('acme-api — Orca')

    // Clearing the attention pane falls back to working (pane-b1 still running)
    coordinator.clearPaneStatus('pane-b2')
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('◌ Orca')

    // Completing the last working pane restores the plain base title
    coordinator.recordPaneStatus('pane-b1', WS_B, null)
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('Orca')
  })

  it('classifies waiting, blocked, and failed turns as attention, working as working, and done as idle', () => {
    expect(classifyAgentPayloadTitleStatus({ state: 'waiting' })).toBe('attention')
    expect(classifyAgentPayloadTitleStatus({ state: 'blocked' })).toBe('attention')
    expect(
      classifyAgentPayloadTitleStatus({
        state: 'done',
        mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 }
      })
    ).toBe('attention')
    expect(classifyAgentPayloadTitleStatus({ state: 'working' })).toBe('working')
    expect(classifyAgentPayloadTitleStatus({ state: 'done' })).toBeNull()
    expect(formatWindowTitleWithStatus('acme-api', 'attention')).toBe('● acme-api')
    expect(formatWindowTitleWithStatus('acme-api', 'working')).toBe('◌ acme-api')
    expect(formatWindowTitleWithStatus('acme-api', 'idle')).toBe('acme-api')
  })

  it('keeps independent status per window without cross-window interference', () => {
    const ownerMap = new Map<WorkspaceIdentity, string>([[WS_B, WIN_B]])
    const titles = new Map<string, string>()

    const coordinator = new WindowTitleStatusCoordinator({
      ownerOf: (ws) => ownerMap.get(ws) ?? MAIN_WINDOW_KEY,
      listFullWindowKeys: () => [MAIN_WINDOW_KEY, WIN_B],
      getBaseTitle: (key) => (key === MAIN_WINDOW_KEY ? 'Orca' : 'acme-api — Orca'),
      setWindowTitle: (key, title) => titles.set(key, title)
    })

    coordinator.recordPaneStatus('pane-a1', WS_A, 'working')
    coordinator.recordPaneStatus('pane-b1', WS_B, 'attention')
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('◌ Orca')
    expect(titles.get(WIN_B)).toBe('● acme-api — Orca')
  })

  it('caches base titles across repeated agent transitions and refreshes only on invalidation', () => {
    const ownerMap = new Map<WorkspaceIdentity, string>([[WS_B, WIN_B]])
    const titles = new Map<string, string>()
    let baseTitleLabel = 'acme-api — Orca'
    let getBaseTitleCalls = 0
    let getAllBaseTitlesCalls = 0

    const coordinator = new WindowTitleStatusCoordinator({
      ownerOf: (ws) => ownerMap.get(ws) ?? MAIN_WINDOW_KEY,
      listFullWindowKeys: () => [MAIN_WINDOW_KEY, WIN_B],
      getBaseTitle: (key) => {
        getBaseTitleCalls += 1
        return key === MAIN_WINDOW_KEY ? 'Orca' : baseTitleLabel
      },
      getAllBaseTitles: () => {
        getAllBaseTitlesCalls += 1
        return new Map([
          [MAIN_WINDOW_KEY, 'Orca'],
          [WIN_B, baseTitleLabel]
        ])
      },
      setWindowTitle: (key, title) => titles.set(key, title)
    })

    coordinator.invalidateBaseTitles()
    expect(getAllBaseTitlesCalls).toBe(1)
    expect(getBaseTitleCalls).toBe(0)

    // Repeated working <-> attention <-> idle transitions must not re-scan or re-resolve base titles.
    coordinator.recordPaneStatus('pane-b1', WS_B, 'working')
    coordinator.recordPaneStatus('pane-b1', WS_B, 'attention')
    coordinator.recordPaneStatus('pane-b1', WS_B, 'working')
    coordinator.recordPaneStatus('pane-b1', WS_B, null)
    expect(getBaseTitleCalls).toBe(0)
    expect(getAllBaseTitlesCalls).toBe(1)
    expect(titles.get(WIN_B)).toBe('acme-api — Orca')

    // Rename / ownership invalidation refreshes the cached title via the single batch resolver.
    baseTitleLabel = 'acme-renamed — Orca'
    coordinator.invalidateBaseTitles()
    expect(getAllBaseTitlesCalls).toBe(2)
    expect(titles.get(WIN_B)).toBe('acme-renamed — Orca')
  })
})
