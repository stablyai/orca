import { TerminalAgentTurnNews } from '../../push/notifications/terminal-agent-turn-news'
import { createHookListenerState } from '#shared/agent-hook-listener/listener-state'
import { normalizeClaudeEvent } from '#shared/agent-hook-listener/providers/claude/claude-events'
import { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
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
import { coldCases, type restartCases } from './terminal-usage-limit-restart-cases.test-fixture'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { StatusRowMutationListener } from '../../../agent-hooks/server/rows/status-subscribers'
import {
  AgentTransitionDetector,
  type AgentPaneChange
} from '../../../agent-hooks/observations/agent-transition-detector'
import type { AutomaticTerminalRuntime } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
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

export function holdOpening(
  runtime: OrcaRuntimeService,
  scenario: (typeof restartCases)[number][0],
  pane: { paneKey: string; pty: RuntimePtyWorktreeRecord },
  exits: string[]
) {
  if (scenario === 'drag during stop') {
    const controller = runtime.parts.ptyHost.ptyController!
    const stop = controller.stopAndWait!
    const { tabId, leafId } = parsePaneKey(pane.paneKey)!
    const failed = vi.spyOn(runtime.parts.workers, 'failActiveDispatchOnExit')
    let drag: Promise<string | null> | undefined
    controller.stopAndWait = (...args) => {
      drag = runtime.parts.restarts.pendingPaneMove(
        pane.pty.worktreeId,
        tabId,
        leafId,
        pane.pty.ptyId
      )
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
  const started = runtime.parts.restoredPanes.startPaneWith(
    { worktreeId, ...parsePaneKey(pane.paneKey)! },
    () => opening.promise,
    (id) => id
  )
  return async () => {
    await vi.advanceTimersByTimeAsync(scenario === 'opening past deadline' ? 91_000 : 0)
    opening.resolve(ptyId)
    expect(exits).toEqual([])
    const dispatch = runtime.parts.recovery.paneRestartDispatchId(pane.paneKey)
    if (dispatch) {
      expect(runtime.parts.recovery.terminalWorkerRestartResume.isHeld(dispatch)).toBe(false)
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
    vi.spyOn(db.dispatchLookup, 'getActiveDispatchForPane').mockImplementationOnce(failRead)
    vi.spyOn(db.remoteStops, 'findActiveRemoteAttachmentForPane').mockImplementationOnce(failRead)
  }
  if (scenario === 'query fails' || scenario === 'query fails after capture') {
    vi.spyOn(db.dispatchLookup, 'getActiveDispatchForTerminal').mockImplementationOnce(failRead)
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
    runtime.parts.orchestration.orchestrationDatabase.current = null
    runtime.parts.orchestration.orchestrationDatabase['startedServices'] = false
    db.onClose(() => {
      const opened = runtime.parts.orchestration.orchestrationDatabase.current
      if (opened && opened !== db) {
        void runtime.parts.orchestration.orchestrationDatabase['checkpoints']?.stop()
        opened.close()
      }
    })
    runtime.parts.orchestration.orchestrationDbPath = vi.fn(() => file)
  }
  const mover = new AutomaticPaneMover({
    paneRestartDispatchId: (key) => runtime.parts.recovery.paneRestartDispatchId(key),
    capturePaneRestartWorker: (p) => runtime.parts.recovery.capturePaneRestartWorker(p),
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: (...args) => runtime.parts.restarts.restartAgentPaneInPlace(...args)
  })
  const openAt = (step: (typeof coldCases)[number][0]) => {
    if (scenario === step) {
      runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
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
    expect(runtime.parts.orchestration.orchestrationDbPath).not.toHaveBeenCalled()
    expect(runtime.parts.orchestration.orchestrationDatabase.current).toBeNull()
  } else if (expected === 'continued') {
    const assignment =
      runtime.parts.orchestration.orchestrationDatabase.current?.dispatches.getDispatchContextById(
        dispatchId
      )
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

export const makeCompletedTurn = (prompt: string) =>
  makeRow({
    prompt,
    mainAgent: { state: 'done', stateStartedAt: NOW },
    stateStartedAt: NOW,
    turnStartedAt: NOW - 10,
    turnEndedAt: NOW
  })

export const makeEarlyLimit = () =>
  makeRow({
    turnStartedAt: NOW,
    turnEndedAt: NOW,
    turnEndDisposition: 'identified',
    observation: {
      origin: 'hook',
      kind: 'transition',
      boundary: true,
      observedAt: NOW,
      authorityId: 'test',
      incarnation: 1,
      revision: 1
    }
  })

export async function observeLimitThenMove(
  row: AgentStatusIpcPayload,
  trigger: TerminalUsageLimit,
  observeWorker: (change: AgentPaneChange) => void
) {
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => 'wt-1',
    subscribeToPtyExit: () => () => {},
    now: () => NOW
  })
  let emit!: StatusRowMutationListener
  detector.attach({
    getStatusSnapshot: () => [],
    getStatusSnapshotForPane: (key) => (key === row.paneKey ? [row] : []),
    subscribeStatusRowMutations: (listener) => {
      emit = listener
      return () => {}
    }
  })
  detector.subscribe((change) => {
    trigger.observe(change)
    observeWorker(change)
  })
  emit({ before: null, after: { paneKey: row.paneKey } })
  await trigger.awaitLimitSwitch(row.paneKey, row.stateStartedAt)
  await new Promise<void>((resolve) => setImmediate(resolve))
  const before = { paneKey: row.paneKey }
  row.paneKey = row.paneKey.replace('tab-1:', 'tab-2:')
  emit({ before, after: { paneKey: row.paneKey } })
  trigger.reconcileHydratedPane(row.paneKey)
  await trigger.awaitLimitSwitch(row.paneKey, row.stateStartedAt)
  await new Promise<void>((resolve) => setImmediate(resolve))
}

export function heldLimit(extra?: string) {
  const state = createHookListenerState()
  normalizeClaudeEvent(state, 'UserPromptSubmit', 'start', PANE_KEY, { prompt: 'start' })
  const status = normalizeClaudeEvent(state, 'StopFailure', '', PANE_KEY, {
    error: 'rate_limit',
    last_assistant_message: "You've hit your limit · resets 8pm (UTC)",
    background_tasks: [
      { id: 'server', type: 'local_bash', command: 'serve', status: 'running' },
      ...(extra && extra !== 'cron' ? [{ id: 'other', type: extra, status: 'running' }] : [])
    ],
    session_crons: extra === 'cron' ? [{ id: 'schedule' }] : []
  })
  if (!status?.mainAgent) {
    throw new Error('Expected a lead turn verdict')
  }
  return makeRow({ ...status, mainAgent: { ...status.mainAgent, stateStartedAt: NOW - 1000 } })
}

export const heldEnd = {
  kind: 'observed',
  phase: 'working',
  paneKey: PANE_KEY,
  workspace: movedToDone().workspace,
  at: NOW,
  heldFailure: true
} as const

export function terminalLimitWorker(
  db: OrchestrationDb,
  h: { trigger: TerminalUsageLimit; currentPtyId: () => string },
  readHookRow: () => AgentStatusIpcPayload | null,
  attached: boolean
) {
  const run = db.runs.createRun({
    objective: 'collect a report',
    coordinatorHandle: 'coordinator',
    coordinatorPaneKey: 'coordinator-tab:coordinator-leaf'
  })
  const task = db.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'claude' }
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: PTY_ID,
    paneKey: PANE_KEY,
    processIncarnation: `incarnation:${PTY_ID}`,
    worktreeId: 'wt-1',
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  const stops = new TerminalWorkerTurnStops({
    getDb: () => (attached ? db : null),
    getHandle: h.currentPtyId,
    getProcessIncarnation: (handle) => `incarnation:${handle}`,
    readHookRow,
    awaitLimitSwitch: (key, startedAt) => h.trigger.awaitLimitSwitch(key, startedAt),
    classifyLimit: (status, now) => h.trigger.classifyLimit(status, now),
    readScreen: vi.fn().mockRejectedValue(new Error('No original stop screen')),
    setTimer: startUnrefTimeout,
    takeOpenApproval: async () => null,
    markApprovalReported: () => {},
    isWaitingForMail: () => false,
    notify: () => {}
  })
  const reports = () => db.runDeliveries.getUnreadRunMailbox(run.id, 20, ['escalation'])

  return {
    stops,
    dispatch,
    reports,
    attach: () => {
      attached = true
    }
  }
}

export function endHeldCommand(trigger: TerminalUsageLimit, row: AgentStatusIpcPayload) {
  row.state = 'done'
  row.stateStartedAt = NOW
  trigger.observe(movedToDone(), row)
  return trigger.awaitLimitSwitch(PANE_KEY, NOW)
}

export const workerStopCases = [
  'early',
  'refused',
  'timeout',
  'adopted',
  'accepted',
  'off',
  'queued',
  'hook',
  'title',
  'held accepted',
  'held cold accepted',
  'held refused',
  'held exhausted'
]

export async function observeLimitAlerts(
  trigger: TerminalUsageLimit,
  row: AgentStatusIpcPayload,
  pane: string,
  awaitLimitSwitch?: (paneKey: string, row: AgentStatusIpcPayload) => Promise<boolean> | null
) {
  const alerts: number[] = []
  let current = makeRow({ state: 'working', mainAgent: undefined })
  const news = new TerminalAgentTurnNews({
    readHookRow: () => trigger.withLimitSwitch(current),
    prepare: () => null,
    deliver: () => alerts.push(Date.now() - NOW),
    setTimer: startUnrefTimeout,
    awaitLimitSwitch
  })
  try {
    news.observe({ ...heldEnd, heldFailure: undefined })
    current = row
    trigger.observe(heldEnd, row)
    news.observe(heldEnd)
    await vi.advanceTimersByTimeAsync(3_000)
    await endHeldCommand(trigger, row)
    news.observe(movedToDone(pane === 'closed' ? { to: 'rest', transition: null } : {}))
    await vi.advanceTimersByTimeAsync(10_000)
    return { alerts, finished: news['finishedTurnByPane'].size }
  } finally {
    news.dispose()
    vi.useRealTimers()
  }
}
