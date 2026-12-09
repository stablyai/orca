import { expect, it } from 'vitest'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { AutomaticPaneMover } from './automatic-pane-move'

// #61317: with the post-switch sweep gone, each usage-limited pane moves on its own; a burst of
// N limited panes must list the provider's panes once, not N times (N^2 records visited).
async function inventoriesForBurst(
  n: number,
  sharedSessions = false
): Promise<{ inventories: number; admitted: number }> {
  const panes: AutomaticSwitchTerminalPane[] = Array.from({ length: n }, (_, i) => ({
    agent: 'claude',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mover reads only ptyId
    pty: { ptyId: `pty-${i}` } as RuntimePtyWorktreeRecord,
    paneKey: `tab-${i}:leaf`,
    session: { key: 'session_id', id: `s-${sharedSessions ? Math.floor(i / 2) : i}` }
  }))
  let inventories = 0
  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    panes: async () => {
      inventories += 1
      return panes
    },
    paneAccount: () => 'acc-a',
    hostAccount: () => 'acc-b'
  }
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId) => ({ ok: true, ptyId: `${ptyId}-next` })
  })
  const outcomes = await Promise.all(panes.map((pane) => mover.movePane('claude', terminal, pane)))
  return { inventories, admitted: outcomes.filter(Boolean).length }
}

it('lists panes once for a burst of N and 10N limited panes', async () => {
  expect(await inventoriesForBurst(10)).toEqual({ inventories: 1, admitted: 10 })
  expect(await inventoriesForBurst(100)).toEqual({ inventories: 1, admitted: 100 })
  // Paired panes share a conversation, so every move is refused without re-listing.
  expect(await inventoriesForBurst(10, true)).toEqual({ inventories: 1, admitted: 0 })
  expect(await inventoriesForBurst(100, true)).toEqual({ inventories: 1, admitted: 0 })
})
