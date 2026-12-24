import { afterEach, expect, it } from 'vitest'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { LEAF_1, PANE } from '../../agent-hooks/server/testing/server.test-fixtures'
import {
  mergeLegacyPaneKeyAliasEntries,
  registerPersistedPaneKeyAlias
} from './pane-alias-normalization'

const ptyId = 'moved-terminal'
const middle = `middle:${LEAF_1}`
const current = `current:${LEAF_1}`
const older = { ptyId, legacyPaneKey: middle, stablePaneKey: `stale:${LEAF_1}`, updatedAt: 1 }
const newer = { ptyId, legacyPaneKey: PANE, stablePaneKey: current, updatedAt: 2 }

afterEach(() => {
  agentHookServer.clearPaneKeyAliasesForPty(ptyId)
})

it.each([
  [older, newer],
  [newer, older]
])('restores the latest owner from conflicting saved addresses (order %#)', (first, second) => {
  for (const entry of mergeLegacyPaneKeyAliasEntries([first, second])) {
    registerPersistedPaneKeyAlias(entry)
  }
  expect(agentHookServer.resolvePaneAuthorityOwner(PANE)).toBe(current)
  expect(agentHookServer.resolvePaneAuthorityOwner(middle)).toBe(current)
})
