import { expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { TerminalUsageLimit } from './terminal-usage-limit'

const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)
const PANE_KEY = 'tab-1:leaf-1'
const FABLE = 'claude-fable-5'

const makePty = (ptyId: string): RuntimePtyWorktreeRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only pane identity and liveness are read.
  ({ ptyId, worktreeId: 'wt-1', connectionId: null, connected: true }) as RuntimePtyWorktreeRecord

it('moves a pane at its turn end, with no continue prompt, once a reading shows its account at the cap', async () => {
  // The turn finished on its own: no refusal for the limit handler to read.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal hook status payload fixture
  const row = {
    agentType: 'claude',
    state: 'done',
    paneKey: PANE_KEY,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: NOW - 1000,
    model: FABLE
  } as AgentStatusIpcPayload
  let hostAccount = 'acc-a'
  let pane: AutomaticSwitchTerminalPane = {
    agent: 'claude',
    pty: makePty('pty-1'),
    paneKey: PANE_KEY,
    session: { key: 'session_id', id: 'sess-1', transcriptPath: '/tmp/a/projects/x/sess-1.jsonl' }
  }
  const accountByPtyId = new Map<string, string | null | undefined>([['pty-1', 'acc-a']])
  const restarted: { ptyId: string; followupPrompt?: string }[] = []
  const paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, session) => {
      restarted.push({ ptyId, followupPrompt: session.followupPrompt })
      pane = { ...pane, pty: makePty(`${ptyId}-next`) }
      return { ok: true, ptyId: pane.pty.ptyId }
    }
  })
  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    panes: async () => [pane],
    paneForKey: (key) => (key === PANE_KEY ? pane : null),
    paneAccount: (candidate) => accountByPtyId.get(candidate.pty.ptyId),
    hostAccount: () => hostAccount,
    noteRestarted: (ptyId, account) => void accountByPtyId.set(ptyId, account),
    limit: () => null,
    // The host account's reading shows the Fable window full; other models still have room.
    limitAhead: (seen) => (seen.model === FABLE ? { resetsAt: NOW + 3600_000 } : null)
  }
  const switchSpy = vi.fn(async (request: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
    hostAccount = 'acc-b'
    void paneMover.moveAfterSwitch('claude', terminal, 'acc-a')
    return { ...request.cuts[0], movedTo: 'Account B' }
  })
  const limits = new TerminalUsageLimit({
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
            switch: switchSpy
          }
        ]
      ]),
    paneMover: () => paneMover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () => (pane.pty.ptyId === 'pty-1' ? row : null),
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    now: () => NOW
  })

  limits.observe({
    kind: 'moved',
    paneKey: PANE_KEY,
    workspace: { worktreeId: 'wt-1', sshHostId: null },
    from: 'working',
    to: 'done',
    at: NOW,
    transition: 'turn-finished'
  })

  await vi.waitFor(() => expect(restarted).toEqual([{ ptyId: 'pty-1', followupPrompt: undefined }]))
  expect(switchSpy.mock.calls.map(([request]) => request.cuts[0])).toMatchObject([
    { subject: { kind: 'terminal', model: FABLE }, cut: { resetsAt: NOW + 3600_000 } }
  ])
  // The turn was not refused, so no limit stop is held back from the worker's coordinator.
  expect(limits.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toBeNull()
})
