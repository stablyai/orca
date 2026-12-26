import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import {
  flushTerminalPaneAccounts,
  peekTerminalPaneAccount,
  recordTerminalPaneAccount,
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../../../runtime/terminal/identity/terminal-pane-account-registry'
import {
  PANE_KEY,
  PTY_ID
} from '../../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import { publishSpawnAccount } from './spawn-account'

let dir: string
vi.mock('../../../codex/configuration/homes/codex-home-paths', () => ({
  getOrcaUserDataPath: () => dir
}))
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-spawn-account-'))
})
afterEach(async () => {
  await flushTerminalPaneAccounts()
  resetTerminalPaneAccountRegistryForTests()
  rmSync(dir, { recursive: true, force: true })
})

const route = { selectionKey: 'host', accountId: 'codex-a' }
function spawn(launchAgent: 'claude' | 'codex' | 'antigravity' | undefined, restored: boolean) {
  return {
    args: {
      cols: 80,
      rows: 24,
      launchAgent,
      resumeProviderSession:
        restored && launchAgent
          ? {
              key:
                launchAgent === 'antigravity'
                  ? ('conversation_id' as const)
                  : ('session_id' as const),
              id: 'sess-1'
            }
          : undefined
    },
    deps: { sendPtySpawnedToRenderer: () => {} },
    result: { id: PTY_ID, incarnationId: 'new' },
    stablePaneOwner: null,
    launchCommand: launchAgent === 'antigravity' ? 'agy' : launchAgent,
    antigravityLaunchAccountId: launchAgent === 'antigravity' ? 'agy-a' : undefined,
    antigravityLaunchSelectionRevision: AGY_HOST_SELECTION.selectionRevision()
  }
}

it.each([false, true])(
  'binds only the launched provider across restart (resume %s)',
  async (restored) => {
    for (const agent of ['codex', 'antigravity', 'claude', undefined] as const) {
      recordTerminalPaneAccount(PTY_ID, {
        provider: 'codex',
        paneKey: PANE_KEY,
        incarnationId: 'old',
        accountId: 'old',
        sessionId: 'wrong'
      })
      const state = spawn(agent, restored)
      publishSpawnAccount(state, PANE_KEY, false, route, 'abc')
      const expected =
        agent === 'codex' || agent === 'antigravity'
          ? {
              provider: agent,
              paneKey: PANE_KEY,
              incarnationId: 'new',
              accountId: agent === 'codex' ? 'codex-a' : 'agy-a',
              launchTokenHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
              ...(restored ? { sessionId: 'sess-1' } : {})
            }
          : null
      expect(peekTerminalPaneAccount(PTY_ID)).toEqual(expected)
      await flushTerminalPaneAccounts()
      resetTerminalPaneAccountRegistryForTests()
      await warmTerminalPaneAccounts()
      publishSpawnAccount(
        { ...state, result: { ...state.result, isReattach: true } },
        PANE_KEY,
        false,
        { ...route, accountId: 'changed' }
      )
      expect(peekTerminalPaneAccount(PTY_ID)).toEqual(expected)
    }
  }
)

it('excludes dropped and foreign resume IDs and suppressed commands', () => {
  publishSpawnAccount(spawn('codex', true), PANE_KEY, true, route)
  expect(peekTerminalPaneAccount(PTY_ID)?.sessionId).toBeUndefined()
  publishSpawnAccount({ ...spawn('claude', true), launchCommand: 'codex' }, PANE_KEY, false, route)
  expect(peekTerminalPaneAccount(PTY_ID)?.sessionId).toBeUndefined()
  publishSpawnAccount({ ...spawn('codex', true), launchCommand: undefined }, PANE_KEY, false, route)
  expect(peekTerminalPaneAccount(PTY_ID)).toBeNull()
})
