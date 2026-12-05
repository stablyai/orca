import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { RuntimeClientEvent } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  installBotWindowTitleNeedsYouSync,
  type BotWindowTitleNeedsYouRuntime
} from './bot-window-title-needs-you'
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

describe('bot window Needs-you title sync (REVIEW-57707)', () => {
  it('never puts a bot Needs-you glyph on main when no bot window is open, and scopes it to the bot window across pop-out and move-back', () => {
    const BOT_HOME = folderWorkspaceKey('bot-home-1')
    const BOT_HOME_ID = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, BOT_HOME)
    const WIN_BOT = 'win-bot'
    let botWindowOpen = false
    let botsEnabled = true
    const titles = new Map<string, string>()
    const clientListeners = new Set<(event: RuntimeClientEvent) => void>()
    const needsYouCounts = vi.fn(async () => ({ counts: { 'bot-1': 2 }, at: 1 }))

    const coordinator = new WindowTitleStatusCoordinator({
      ownerOf: (ws) => (botWindowOpen && ws === BOT_HOME_ID ? WIN_BOT : MAIN_WINDOW_KEY),
      listFullWindowKeys: () => (botWindowOpen ? [MAIN_WINDOW_KEY, WIN_BOT] : [MAIN_WINDOW_KEY]),
      getBaseTitle: (key) => (key === MAIN_WINDOW_KEY ? 'Orca' : 'Layout owner — Orca'),
      setWindowTitle: (key, title) => titles.set(key, title)
    })

    const currentClaims = (): WindowClaims[] =>
      botWindowOpen
        ? [
            {
              windowKey: WIN_BOT,
              claims: [
                {
                  kind: 'bot',
                  hostId: LOCAL_EXECUTION_HOST_ID,
                  homeWorkspaceKey: BOT_HOME,
                  botId: 'bot-1'
                }
              ]
            }
          ]
        : []

    const fakeRuntime = {
      bots: {
        enabled: () => botsEnabled,
        list: () => [{ id: 'bot-1', folderWorkspaceId: 'bot-home-1' }]
      },
      botItems: { needsYouCounts },
      onBotsWritten: () => () => {},
      onClientEvent: (listener: (event: RuntimeClientEvent) => void) => {
        clientListeners.add(listener)
        return () => clientListeners.delete(listener)
      },
      windowOwnership: {
        claimsSnapshot: () => ({ claims: currentClaims(), ownerByWorkspace: {} }),
        ownerOf: (ws: WorkspaceIdentity) =>
          botWindowOpen && ws === BOT_HOME_ID ? WIN_BOT : MAIN_WINDOW_KEY,
        hasSecondaryClaims: () => botWindowOpen
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double covering only members read by installBotWindowTitleNeedsYouSync
    } as unknown as BotWindowTitleNeedsYouRuntime

    const sync = installBotWindowTitleNeedsYouSync(fakeRuntime, coordinator)
    coordinator.invalidateBaseTitles()
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('Orca')
    expect(needsYouCounts).not.toHaveBeenCalled()

    // Single-window mode: a botsChanged Needs-you count must NOT put a lasting dot on main.
    for (const listener of clientListeners) {
      listener({
        type: 'botsChanged',
        kinds: ['items'],
        needsYou: { counts: { 'bot-1': 2 }, at: 10 }
      })
    }
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('Orca')

    // Popping out the bot window applies the cached count to the bot window only.
    botWindowOpen = true
    sync.syncOnOwnershipChanged()
    coordinator.invalidateBaseTitles()
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('Orca')
    expect(titles.get(WIN_BOT)).toBe('● Layout owner — Orca')

    // Closing the bot window clears the glyph before main syncs so main stays plain 'Orca'.
    botWindowOpen = false
    sync.syncOnOwnershipChanged()
    coordinator.invalidateBaseTitles()
    expect(titles.get(MAIN_WINDOW_KEY)).toBe('Orca')

    // Turning bots off while a bot window is open clears its glyph immediately.
    botWindowOpen = true
    sync.syncOnOwnershipChanged()
    coordinator.invalidateBaseTitles()
    expect(titles.get(WIN_BOT)).toBe('● Layout owner — Orca')
    botsEnabled = false
    for (const listener of clientListeners) {
      listener({ type: 'settingsChanged', keys: ['botsEnabled'] })
    }
    expect(titles.get(WIN_BOT)).toBe('Layout owner — Orca')

    sync.dispose()
  })
})
