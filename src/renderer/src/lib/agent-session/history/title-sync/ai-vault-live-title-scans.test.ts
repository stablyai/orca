import { afterEach, describe, expect, it, vi } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { registerRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import type { AiVaultSessionTitlesArgs } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import { startAiVaultTabTitleSync } from './ai-vault-tab-title-sync'
import { makeState } from './ai-vault-tab-title-test-fixture'

const IDLE_LEAF = '00000000-0000-4000-8000-000000000002'

function twoSessions() {
  const store = makeState({ executionHostId: 'local', path: '/repo', worktreeId: 'wt-1' })
  const [tab] = store.getState().tabsByWorktree['wt-1']
  const [paneKey, status] = [...store.getState().agentStatusByPaneKey.entries()][0]!
  const idlePaneKey = `tab-2:${IDLE_LEAF}`
  store.update({
    agentStatusByPaneKey: acceptedAgentStatuses([
      [paneKey, status],
      [
        idlePaneKey,
        {
          ...status,
          paneKey: idlePaneKey,
          tabId: 'tab-2',
          providerSession: { key: 'session_id', id: 'idle-session' }
        }
      ]
    ]),
    tabsByWorktree: { 'wt-1': [tab, { ...tab, id: 'tab-2' }] },
    terminalLayoutsByTabId: {
      ...store.getState().terminalLayoutsByTabId,
      'tab-2': {
        root: { type: 'leaf', leafId: IDLE_LEAF },
        activeLeafId: IDLE_LEAF,
        expandedLeafId: null
      }
    }
  })
  return store
}

describe('live title scans', () => {
  afterEach(() => vi.useRealTimers())

  it.each(['finds no name', 'fails'])(
    'paces an unnamed session and leaves other sessions alone when the lookup %s',
    async (outcome) => {
      vi.useFakeTimers()
      const store = twoSessions()
      const unregister = registerRuntimeTerminalTab({
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sync only maps a leaf to its pane id.
        getManager: () => ({ getNumericIdForLeaf: () => 1 }) as never,
        getContainer: () => null,
        getPtyIdForPane: () => null,
        getTabWideAgentHintLeafId: () => null
      })
      const readsAt: Record<string, number[]> = { 'codex-session': [], 'idle-session': [] }
      let retitle: (tabIds: ReadonlySet<string>) => void = () => {}
      const stop = startAiVaultTabTitleSync({
        getState: store.getState,
        subscribe: (listener) =>
          store.subscribe((next, previous) => listener(next, previous, new Map(), new Map())),
        subscribeLiveTitles: (listener) => {
          retitle = listener
          return () => {}
        },
        readStatuses: () => new Map(),
        scheduleReconcile: (callback) => {
          const timer = setTimeout(callback, 1_000)
          return () => clearTimeout(timer)
        },
        resolveSessionTitles: async ({ requests }: AiVaultSessionTitlesArgs) => {
          for (const request of requests) {
            readsAt[request.sessionId]!.push(Date.now())
          }
          if (outcome === 'fails') {
            throw new Error('host unreachable')
          }
          return { titles: [] }
        }
      })
      try {
        for (let second = 0; second < 60; second++) {
          // The live layer changes titles in place, without a store notification.
          store.getState().runtimePaneTitlesByTabId['tab-1'] = { 1: `step ${second}` }
          retitle(new Set(['tab-1']))
          await vi.advanceTimersByTimeAsync(1_000)
        }
        const retitledReads = readsAt['codex-session']!
        const gaps = retitledReads.slice(1).map((at, index) => at - retitledReads[index]!)
        expect(retitledReads.length).toBeGreaterThan(5)
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(5_000)
        expect(readsAt['idle-session']!.length).toBeLessThanOrEqual(3)
      } finally {
        stop()
        unregister()
      }
    }
  )
})
