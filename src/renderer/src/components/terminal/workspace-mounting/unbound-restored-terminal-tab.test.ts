import { afterEach, expect, it } from 'vitest'
import {
  clearTerminalProviderGoneSessions,
  markTerminalProviderSessionBound,
  probeTerminalProviderGoneSessions
} from '../provider-snapshots/terminal-provider-gone-sessions'
import {
  isUnboundRestoredTerminalTab,
  shouldDeferHiddenRestoredTab
} from './unbound-restored-terminal-tab'

afterEach(() => {
  clearTerminalProviderGoneSessions()
})

it('holds a sleeping tab without treating it as gone if it reattaches before the answer', async () => {
  const ptyId = 'repo::/work/team@@saved'
  const tab = { id: 'tab', restoredFromSession: true, ptyId } as const
  const state = {
    terminalPaneStartsByPaneKey: { 'tab:leaf': { status: 'sleeping' as const } },
    terminalLayoutsByTabId: {
      tab: {
        root: { type: 'leaf' as const, leafId: 'leaf' },
        activeLeafId: 'leaf',
        expandedLeafId: null,
        ptyIdsByLeafId: { leaf: ptyId }
      }
    },
    ptyIdsByTabId: { tab: [ptyId] },
    pendingStartupByTabId: {}
  }
  const probe = probeTerminalProviderGoneSessions([ptyId], async (ids) => ids)
  expect(shouldDeferHiddenRestoredTab(tab, state)).toBe(true)
  expect(isUnboundRestoredTerminalTab(tab, state)).toBe(false)

  markTerminalProviderSessionBound(ptyId)
  await probe
  expect(shouldDeferHiddenRestoredTab(tab, state)).toBe(false)
})
