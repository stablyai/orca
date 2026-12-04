import { afterEach, expect, it } from 'vitest'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../native-chat/local-sessions/local-structured-session-owner'
import {
  isWebSessionCloseIntentPending,
  recordWebSessionCloseIntent
} from '../web-session-tabs-sync/closing/web-session-close-intent'
import {
  peekWebSessionFocusIntent,
  recordWebSessionFocusIntent
} from '../web-session-tabs-sync/navigation/web-session-focus-intent'
import { hostSessionTabIdsByLocalTabForWorktree } from '../web-session-tabs-sync/identity/tracking-mappings'
import { syncDrawnWebSessionTabsSnapshotLedgers } from '../web-session-tabs-sync/snapshots/apply-snapshot'
import { applyWebSessionTabsSnapshot } from '../web-session-tabs-sync/snapshots/snapshot-api'
import {
  NOW,
  WT,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'

afterEach(() => {
  resetWebSessionTabsSyncTestState()
})

it('syncDrawnWebSessionTabsSnapshotLedgers matches applyWebSessionTabsSnapshot ledger side effects', () => {
  const snapshot = makeSnapshot(
    [
      {
        id: 'host-chat-1',
        type: 'agent-session',
        sessionId: 'sess-1',
        agent: 'claude',
        title: 'Chat 1',
        isActive: false
      },
      {
        id: 'host-chat-2',
        type: 'agent-session',
        sessionId: 'sess-2',
        agent: 'claude',
        title: 'Chat 2',
        isActive: true
      }
    ],
    { activeTabId: 'host-chat-2', activeTabType: 'agent-session' }
  )
  const applyOptions = {
    contentScope: 'agent-session' as const,
    preserveLocalLayout: true,
    terminalPtyMode: 'local' as const
  }

  const runWith = (runner: (state: ReturnType<typeof makeState>) => void) => {
    resetWebSessionTabsSyncTestState()
    const owner = { environmentId: LOCAL_STRUCTURED_SESSION_OWNER }
    recordWebSessionCloseIntent(owner, WT, 'host-closed-earlier', NOW)
    recordWebSessionCloseIntent(owner, WT, 'host-chat-1', NOW)
    recordWebSessionFocusIntent(owner, WT, 'host-chat-2')
    const state = makeState()
    runner(state)
    return {
      closedEarlierPending: isWebSessionCloseIntentPending(owner, WT, 'host-closed-earlier', NOW),
      stillPresentClosePending: isWebSessionCloseIntentPending(owner, WT, 'host-chat-1', NOW),
      focusIntent: peekWebSessionFocusIntent(owner, WT),
      mappedHostTabIds: [
        ...hostSessionTabIdsByLocalTabForWorktree(LOCAL_STRUCTURED_SESSION_OWNER, WT).entries()
      ]
    }
  }

  const fullResult = runWith((state) => {
    applyWebSessionTabsSnapshot(
      state,
      snapshot,
      LOCAL_STRUCTURED_SESSION_OWNER,
      NOW,
      applyOptions,
      new Set()
    )
  })
  const ledgerOnlyResult = runWith((state) => {
    syncDrawnWebSessionTabsSnapshotLedgers(
      state,
      snapshot,
      LOCAL_STRUCTURED_SESSION_OWNER,
      NOW,
      applyOptions
    )
  })

  expect(ledgerOnlyResult).toEqual(fullResult)
  expect(ledgerOnlyResult.closedEarlierPending).toBe(false)
  expect(ledgerOnlyResult.stillPresentClosePending).toBe(true)
  expect(ledgerOnlyResult.focusIntent).toBeNull()
  expect(ledgerOnlyResult.mappedHostTabIds).toEqual([
    ['structured-agent-session-sess-2', 'host-chat-2']
  ])
})
