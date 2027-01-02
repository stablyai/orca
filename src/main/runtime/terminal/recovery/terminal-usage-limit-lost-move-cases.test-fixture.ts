import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { OrcaRuntimeService } from '../../orca-runtime'
import { quietRuntimeNotifier } from '../../client/events/runtime-notifier.test-fixture'
import type { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { makeOnwardTestAdapter, type AccountPane } from './terminal-usage-limit-gate.test-fixture'
import { makePty, makeRow, movedToDone, NOW, PANE_KEY } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

type LostMoveCaseOpts = {
  ok?: true
  off?: true
  picked?: string
  replacing?: true
  isWorkspaceAsleep?: (id: string) => boolean
  replacementRow?: () => AgentStatusIpcPayload | null
  dispatchId?: string
}

const doneSuccess = () =>
  makeRow({
    stateStartedAt: NOW + 10,
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: NOW + 10 }
  })

export const LOST_MOVE_CASES: readonly [number, LostMoveCaseOpts][] = [
  [1, {}],
  [1, { replacementRow: () => makeRow({ sessionBoundary: true }) }],
  [0, { ok: true }],
  [0, { off: true }],
  [0, { picked: 'acc-c', replacing: true }],
  [1, { picked: 'acc-c' }],
  [0, { isWorkspaceAsleep: (id) => id === 'wt-1' }],
  [0, { replacementRow: () => makeRow({ state: 'working', stateStartedAt: NOW + 10 }) }],
  [0, { replacementRow: doneSuccess }],
  [0, { dispatchId: 'disp-1' }]
]

export async function withRealTellMoveFailed(
  replacing: boolean,
  run: (tell: (r: AgentStatusIpcPayload) => void, claim: () => void) => Promise<void>
): Promise<AgentStatusIpcPayload[]> {
  const runtime = new OrcaRuntimeService()
  const told: AgentStatusIpcPayload[] = []
  let release: ((id?: string) => void) | undefined
  runtime.parts.window.setNotifier(
    quietRuntimeNotifier({ terminalMoveFailed: ({ row }) => told.push(row) })
  )
  try {
    const pane = { worktreeId: 'wt-1', ...parsePaneKey(PANE_KEY)! }
    const claim = () => {
      if (replacing) {
        release = runtime.parts.restoredPanes.paneStarter().claimReplacement(pane, 'pty-1-next')
      }
    }
    await run(runtime.parts.usageLimits.terminalUsageLimit['deps'].tellMoveFailed!, claim)
    return told
  } finally {
    release?.()
    runtime.parts.window.setNotifier(null)
  }
}

async function runProviderLostMove(
  mode: 'codex-picked' | 'agy-continued' | 'agy-stopped'
): Promise<number> {
  let host = 'acc-a'
  const told: AgentStatusIpcPayload[] = []
  const codex = mode === 'codex-picked'
  const provider = codex ? 'codex' : 'antigravity'
  const session = codex
    ? { key: 'session_id' as const, id: 'sess-1' }
    : { key: 'conversation_id' as const, id: 'conv-1' }
  let pane: AccountPane = {
    agent: provider,
    paneKey: PANE_KEY,
    session,
    pty: { ...makePty(), incarnationId: 'inc-a' },
    account: 'acc-a'
  }
  const fail = { error: 'usage_limit_exceeded', message: 'limit' }
  const row = makeRow({
    agentType: provider,
    worktreeId: 'wt-1',
    providerSession: session,
    ...(codex && {
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000, failure: fail }
    })
  })
  const adapter = makeOnwardTestAdapter({
    provider,
    panes: () => [pane],
    paneForKey: (k) => (k === PANE_KEY ? pane : null),
    host: () => host,
    limit: () => ({ resetsAt: NOW + 60_000 }),
    onSwitch: (cut) => ({ ...cut, movedTo: (host = 'acc-b') })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AutomaticPaneMover double for unit tests
  const mover = {
    movePane: async () => {
      if (codex) {
        host = 'acc-c'
        return { moved: false as const, reason: 'create_failed' as const }
      }
      pane = {
        ...pane,
        session: null,
        pty: { ...makePty('pty-b'), incarnationId: 'inc-b' },
        account: 'acc-b'
      }
      return {
        moved: true as const,
        ptyId: 'pty-b',
        followupAccepted: Promise.resolve(mode === 'agy-continued')
      }
    }
  } as unknown as AutomaticPaneMover
  const t = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([[provider, adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: codex ? 'CODEX_HOME' : 'HOME', path: '/tmp/a' }),
    readHookRow: () => (pane.pty.ptyId === 'pty-1' ? row : null),
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    tellMoveFailed: (r) => told.push(r),
    now: () => NOW
  })
  t.observe(movedToDone())
  await t.awaitLimitSwitch(PANE_KEY, NOW - 1000)
  return told.length
}

export const runProviderLostMoves = () =>
  Promise.all((['codex-picked', 'agy-continued', 'agy-stopped'] as const).map(runProviderLostMove))
