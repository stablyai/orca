import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { expect, vi } from 'vitest'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import SyncDatabase from '../../../sqlite/sync-database'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { TerminalUsageLimit } from './terminal-usage-limit'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type { AutomaticTerminalRuntime } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export const PANE_KEY = 'tab-1:leaf-1'
export const PTY_ID = 'pty-1'
export const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)

export const makeRow = (overrides: Partial<AgentStatusIpcPayload> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal hook status payload fixture for unit tests
  ({
    agentType: 'claude',
    state: 'done',
    paneKey: PANE_KEY,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: NOW - 1000,
    mainAgent: {
      state: 'done',
      outcome: 'failure',
      stateStartedAt: NOW - 1000,
      failure: { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" }
    },
    ...overrides
  }) as AgentStatusIpcPayload

export const movedToDone = (
  overrides: Partial<Extract<AgentPaneChange, { kind: 'moved' }>> = {}
): Extract<AgentPaneChange, { kind: 'moved' }> => ({
  kind: 'moved',
  paneKey: PANE_KEY,
  workspace: { worktreeId: 'wt-1', sshHostId: null },
  from: 'working',
  to: 'done',
  at: NOW,
  transition: 'errored',
  ...overrides
})

export const makePty = (ptyId = PTY_ID): RuntimePtyWorktreeRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal PTY record fixture for unit tests
  ({
    ptyId,
    worktreeId: 'wt-1',
    cwd: '/tmp/wt-1',
    connectionId: null,
    connected: true
  }) as unknown as RuntimePtyWorktreeRecord

export const makeMockRuntime = (
  pty: RuntimePtyWorktreeRecord,
  overrides: Partial<AutomaticTerminalRuntime> = {}
): AutomaticTerminalRuntime =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AutomaticTerminalRuntime test double
  ({
    ptysById: new Map([[pty.ptyId, pty]]),
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 1,
    agyTerminalNotes: new Map(),
    agyPanePlans: async () => {},
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: {
      getClaudeAccountsSnapshot: () => ({
        activeAccountId: null,
        systemDefaultDir: '/tmp/sys',
        accountDirs: {}
      })
    },
    store: () => undefined,
    isReattachedPty: () => false,
    getPtyRecordForPaneKey: () => pty,
    paneOfPty: () => ({ paneKey: PANE_KEY }),
    listClaudePanes: () => [],
    snapshotAgyHostPtys: () => [],
    claudePaneOf: () => null,
    getAgentStatusRowsForPane: () => [],
    agyTerminalOf: () => null,
    agyInFront: async () => true,
    forgetAgyInvocation: () => {},
    ...overrides
  }) as unknown as AutomaticTerminalRuntime

const coldCases = [
  ['no file', 'ordinary'],
  ['cold empty', 'ordinary'],
  ['locked file', 'ordinary'],
  ['cold assigned', 'continued', 'reattach'],
  ['opens empty', 'ordinary'],
  ['opens assigned', 'continued'],
  ['opens during stop', 'continued'],
  ['opens after stop', 'continued'],
  ['opens at spawn', 'continued']
] as const

export const restartCases = [
  ...coldCases,
  ['moved tab', 'continued'],
  ['opening worker', 'continued'],
  ['drag during stop', 'continued'],
  ['opening terminal', 'ordinary'],
  ['opening past deadline', 'untouched'],
  ['query fails', 'ordinary'],
  ['query fails after capture', 'untouched'],
  ['stop', 'untouched'],
  ['missing session', 'untouched'],
  ['reassignment', 'untouched'],
  ['failed create', 'failed'],
  ['success', 'continued'],
  ['codex', 'continued'],
  ['deadline before stop', 'untouched'],
  ['deadline during stop', 'continued'],
  ['deadline after stop', 'continued'],
  ['deadline during spawn', 'continued'],
  ['deadline awaiting bind', 'continued'],
  ['failed stop after exit', 'failed'],
  ['settled during switch', 'untouched'],
  ['reassigned while warming', 'untouched'],
  ['settled', 'untouched', 'hidden'],
  ['reassigned', 'untouched', 'hidden'],
  ['success', 'continued', 'live'],
  ['codex', 'continued', 'live'],
  ['unassigned', 'ordinary', 'live'],
  ['settled', 'untouched', 'live changed'],
  ['reassigned', 'untouched', 'live changed'],
  ['settled', 'untouched', 'reattach'],
  ['reassigned', 'untouched', 'reattach'],
  ['settled', 'untouched', 'late'],
  ['reassigned', 'untouched', 'late'],
  ['reused id', 'failed'],
  ['account changed during spawn', 'failed']
] as const

export function holdOpening(
  runtime: OrcaRuntimeService,
  scenario: (typeof restartCases)[number][0],
  pane: { paneKey: string; pty: RuntimePtyWorktreeRecord },
  exits: string[]
) {
  if (scenario === 'drag during stop') {
    const controller = runtime['ptyController']!
    const stop = controller.stopAndWait!
    const { tabId, leafId } = parsePaneKey(pane.paneKey)!
    const failed = vi.fn(runtime['observeWorkerTerminalExit'].bind(runtime))
    runtime['observeWorkerTerminalExit'] = failed
    let drag: Promise<string | null> | undefined
    controller.stopAndWait = (...args) => {
      drag = runtime.pendingPaneMove(pane.pty.worktreeId, tabId, leafId, pane.pty.ptyId)
      return stop(...args)
    }
    return async () => {
      await vi.advanceTimersByTimeAsync(121_000)
      expect(await drag).toBeNull()
      expect(failed).not.toHaveBeenCalled()
    }
  }
  if (!scenario.startsWith('opening ')) {
    return
  }
  const opening = Promise.withResolvers<string>()
  const { worktreeId, ptyId } = pane.pty
  const started = runtime['startPaneWith'](
    { worktreeId, ...parsePaneKey(pane.paneKey)! },
    () => opening.promise,
    (id) => id
  )
  return async () => {
    await vi.advanceTimersByTimeAsync(scenario === 'opening past deadline' ? 91_000 : 0)
    opening.resolve(ptyId)
    expect(exits).toEqual([])
    const dispatch = runtime.paneRestartDispatchId(pane.paneKey)
    if (dispatch) {
      expect(runtime['terminalWorkerRestartResume'].isHeld(dispatch)).toBe(false)
    }
    await started
  }
}

export function restartMover(
  runtime: OrcaRuntimeService,
  scenario: (typeof restartCases)[number][0],
  db: OrchestrationDb,
  directories: string[]
) {
  const failRead = () => {
    throw new Error('database is locked')
  }
  if (scenario === 'query fails') {
    vi.spyOn(db, 'getActiveDispatchForPane').mockImplementationOnce(failRead)
    vi.spyOn(db, 'findActiveRemoteAttachmentForPane').mockImplementationOnce(failRead)
  }
  if (scenario === 'query fails' || scenario === 'query fails after capture') {
    vi.spyOn(db, 'getActiveDispatchForTerminal').mockImplementationOnce(failRead)
  }
  if (coldCases.some(([name]) => name === scenario)) {
    const dir = mkdtempSync(join(tmpdir(), 'orca-limit-'))
    directories.push(dir)
    const file = join(dir, 'orchestration.db')
    if (scenario !== 'no file') {
      db.db.prepare('VACUUM INTO ?').run(file)
    }
    if (scenario === 'locked file') {
      const lock = new SyncDatabase(file)
      lock.exec('BEGIN EXCLUSIVE')
      db.onClose(() => lock.close())
    }
    runtime['_orchestrationDb'] = null
    runtime['orchestrationDbServicesStarted'] = false
    db.onClose(() => {
      const opened = runtime['_orchestrationDb']
      if (opened && opened !== db) {
        void runtime['orchestrationCheckpoints']?.stop()
        opened.close()
      }
    })
    runtime['orchestrationDbPath'] = vi.fn(() => file)
  }
  const mover = new AutomaticPaneMover({
    paneRestartDispatchId: (key) => runtime.paneRestartDispatchId(key),
    capturePaneRestartWorker: (p) => runtime.capturePaneRestartWorker(p),
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: (...args) => runtime.restartAgentPaneInPlace(...args)
  })
  const openAt = (step: (typeof coldCases)[number][0]) => {
    if (scenario === step) {
      runtime.getExistingOrchestrationDbForReceipts()
    }
  }
  return { mover, openAt }
}

export function expectRestartDatabase(
  runtime: OrcaRuntimeService,
  scenario: (typeof restartCases)[number][0],
  dispatchId: string,
  expected: (typeof restartCases)[number][1],
  heldBeforeExit: boolean
) {
  if (expected === 'continued' || expected === 'ordinary') {
    expect(heldBeforeExit).toBe(expected === 'continued' && !scenario.startsWith('opens '))
  }
  if (scenario === 'cold empty' || scenario === 'no file' || scenario === 'locked file') {
    expect(runtime['orchestrationDbPath']).not.toHaveBeenCalled()
    expect(runtime['_orchestrationDb']).toBeNull()
  } else if (expected === 'continued') {
    const assignment = runtime['_orchestrationDb']?.getDispatchContextById(dispatchId)
    const afterExit = scenario === 'opens after stop' || scenario === 'opens at spawn'
    expect(assignment?.status).toBe('dispatched')
    expect(assignment?.process_incarnation).toBe(
      afterExit ? 'pty-mailbox:mailbox-incarnation' : 'pty-new:inc-new'
    )
  }
}

export function observeTerminalLimit(
  adapter: AutomaticSwitchAdapter,
  mover: AutomaticPaneMover,
  paneKey: string,
  timing: 'hidden' | 'late' | 'reattach' | 'live' | 'live changed' | undefined,
  changeAssignment: () => void
) {
  const row = makeRow({ paneKey, agentType: adapter.provider })
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([[adapter.provider, adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({
      variable: adapter.provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR',
      path: '/tmp/a'
    }),
    readHookRow: () => row,
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    now: Date.now
  })
  const terminal = adapter.terminal!
  const paneForKey = terminal.paneForKey!
  const live = timing === 'live' || timing === 'live changed'
  let hidden = timing === 'hidden' || timing === 'reattach' || live
  terminal.paneForKey = (key) => (hidden ? null : paneForKey(key))
  if (timing === 'reattach' || live) {
    if (live) {
      trigger.observe(movedToDone({ paneKey }))
    } else {
      trigger.reconcileHydratedPane(paneKey)
    }
    void trigger.awaitLimitSwitch(paneKey, row.stateStartedAt)!.then(() => {
      if (timing !== 'live') {
        changeAssignment()
      }
      if (timing === 'live changed') {
        // Replayed status can have a new timestamp for the same underlying turn.
        row.stateStartedAt = NOW
      }
      hidden = false
      trigger.reconcileHydratedPane(paneKey)
      trigger.reconcileHydratedPane(paneKey)
    })
  } else {
    if (timing) {
      const warm = Promise.withResolvers<boolean>()
      terminal.warm = () => warm.promise
      setTimeout(
        () => {
          changeAssignment()
          hidden = false
          warm.resolve(true)
        },
        timing === 'late' ? 91_000 : 1
      )
    }
    trigger.observe(movedToDone({ paneKey }))
  }
  return () => trigger.awaitLimitSwitch(paneKey, row.stateStartedAt)
}
