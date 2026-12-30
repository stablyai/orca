import { afterEach, expect, it } from 'vitest'
import {
  _internals,
  markPinnedClaudePtySpawned
} from '../../../claude-accounts/claude-pinned-pty-registry'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { createClaudeAutomaticTerminalAdapter } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  NOW,
  PANE_KEY,
  PTY_ID
} from './terminal-usage-limit.test-fixture'

afterEach(() => _internals.reset())

function limitOutcome() {
  const row = makeRow()
  const pty = makePty()
  const mover = new AutomaticPaneMover({
    paneRestartDispatchId: () => 'dispatch-1',
    isSwitchingEnabled: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async () => ({ ok: false, reason: 'busy' })
  })
  const terminal = createClaudeAutomaticTerminalAdapter(
    makeMockRuntime(pty, { getPtyRecordForPaneKey: () => pty, claudePaneOf: () => null })
  )
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () =>
      new Map([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            after: () => 0,
            idle: () => true,
            stateKey: () => 'k',
            terminal,
            switch: async () => undefined
          }
        ]
      ]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () => row,
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    now: () => NOW
  })
  trigger.observe(movedToDone())
  return trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
}

it('never reports that a limited worker on a pinned account may continue by itself', async () => {
  expect(await limitOutcome()).toEqual({ outcome: 'unmoved', mayContinue: true })
  markPinnedClaudePtySpawned(PTY_ID, 'acct-b')
  expect(await limitOutcome()).toEqual({ outcome: 'unmoved' })
})
