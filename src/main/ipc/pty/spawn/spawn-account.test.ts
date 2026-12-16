import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { createPersistedPaneAccountOps } from '../../../runtime/terminal/identity/terminal-pane-account-match'
import {
  flushTerminalPaneAccounts,
  peekTerminalPaneAccount,
  recordTerminalPaneAccount,
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../../../runtime/terminal/identity/terminal-pane-account-registry'
import { createClaudeAutomaticTerminalAdapter } from '../../../runtime/session-lifecycle/projection/automatic-terminal-adapters'
import { AutomaticPaneMover } from '../../../runtime/session-lifecycle/projection/automatic-pane-move'
import { TerminalUsageLimit } from '../../../runtime/terminal/recovery/terminal-usage-limit'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  NOW,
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

it.each([false, true])('moves a limited Claude pane (persisted %s)', async (persisted) => {
  publishSpawnAccount(spawn('claude', true), PANE_KEY, false, route)
  const pty = { ...makePty(), incarnationId: 'new' }
  const session = {
    key: 'session_id' as const,
    id: 'sess-1',
    transcriptPath: persisted ? undefined : '/tmp/a/projects/x/sess-1.jsonl'
  }
  if (persisted) {
    recordTerminalPaneAccount(PTY_ID, {
      provider: 'claude',
      paneKey: PANE_KEY,
      incarnationId: 'new',
      accountId: 'a'
    })
    await flushTerminalPaneAccounts()
    resetTerminalPaneAccountRegistryForTests()
  }
  const ptys = new Map([[PTY_ID, pty]])
  let activeAccountId = 'a'
  const row = makeRow({ providerSession: session })
  const tokenHash = 'launch-b'
  const terminal = createClaudeAutomaticTerminalAdapter(
    makeMockRuntime(pty, {
      ptysById: ptys,
      persistedPaneAccounts: createPersistedPaneAccountOps(ptys, () => ({ paneKey: PANE_KEY }), {
        getHydratedLaunchTokenHashForPaneKey: () => tokenHash
      }),
      accounts: {
        getClaudeAccountsSnapshot: () => ({
          activeAccountId,
          accounts: [
            {
              id: 'a',
              home: '/tmp/a',
              email: 'a@example.test',
              authMethod: 'unknown',
              createdAt: 1,
              updatedAt: 1,
              lastAuthenticatedAt: 1
            }
          ]
        })
      },
      getClaudeSelectionEpoch: () => (activeAccountId === 'a' ? 1 : 2),
      getPtyRecordForPaneKey: () => [...ptys.values()][0],
      claudePaneOf: (current) => ({ pty: current, session }),
      listClaudePanes: () => [...ptys.values()].map((current) => ({ pty: current, session })),
      getAgentStatusRowsForPane: () => [row]
    })
  )
  terminal.paneStillMoves = () => true
  const moves: unknown[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (id, s) => {
      moves.push([id, s.providerSession?.id, activeAccountId, s.followupPrompt])
      ptys.delete(id)
      ptys.set('next', { ...makePty('next'), incarnationId: 'next' })
      return { ok: true, ptyId: 'next', followupAccepted: Promise.resolve(true) }
    }
  })
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    paneMover: () => mover,
    phaseOf: () => 'done',
    now: () => NOW,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () => row,
    readCooldowns: () => undefined,
    adapters: () =>
      new Map([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            after: () => 0,
            idle: () => true,
            stateKey: () => 'key',
            terminal,
            switch: async ({ cuts }) => {
              activeAccountId = 'b'
              await mover.moveAfterSwitch('claude', terminal, 'a')
              return { ...cuts[0], movedTo: 'Account B' }
            }
          }
        ]
      ])
  })
  trigger.observe(movedToDone())
  expect(await trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
    outcome: 'moved',
    continued: true
  })
  expect(moves).toEqual([[PTY_ID, 'sess-1', 'b', NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE]])
  expect(peekTerminalPaneAccount('next')).toMatchObject({
    provider: 'claude',
    accountId: 'b',
    launchTokenHash: 'launch-b',
    sessionId: 'sess-1'
  })
})
