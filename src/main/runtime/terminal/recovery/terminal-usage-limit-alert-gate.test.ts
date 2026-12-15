import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { buildAgentNotificationId } from '../../../../shared/agent-status/presentation/agent-notification-id'
import { AGENT_DONE_QUIET_MS } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import * as gate from '../../../ipc/notifications/terminal-limit-notification-gate'
import { createAnnouncedNotificationRegistry } from '../../../notifications/announced-notification-registry'
import { createNotificationDeliveryService } from '../../../notifications/notification-delivery-service'
import type * as sw from '../../../providers/accounts/automatic-switch-adapter'
import { unrefTimer } from '../../construction/orca-runtime-terminal-worker-restart-resume'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { TerminalAgentPhonePush } from '../../push/notifications/terminal-agent-phone-push'
import { TERMINAL_QUERY_METHODS } from '../../rpc/methods/terminal/terminal-query-methods'
import * as move from '../../session-lifecycle/projection/automatic-pane-move'
import { settleTerminalOutcomeKey, type TerminalOutcomeEntry } from './terminal-outcome-tracking'
import { deliverTerminalAgentLaunchPrompt } from '../../rpc/methods/agent-launch/agent-launch-terminal-prompt'
import { buildAgentFailureNotificationText } from '../../../ipc/notifications/agent-failure-notification-body'
import { TerminalUsageLimit } from './terminal-usage-limit'
import * as fix from './terminal-usage-limit.test-fixture'

const { NOW, PANE_KEY, PTY_ID, makePty, makeRow, movedToDone } = fix
const WT = 'wt-1'
const WS = { worktreeId: WT, sshHostId: null }
const [NOOP, NULL, FALSE, TRUE] = [() => {}, () => null, () => false, () => true]
const SETTINGS = {
  ...getDefaultNotificationSettings(),
  terminalBell: true,
  suppressWhenFocused: false,
  notifyHiddenWorkspaces: true
}
const rpcMethod = TERMINAL_QUERY_METHODS.find((m) => m.name === 'terminal.limitSwitchStatus')!
const activeRigs: { close(): void }[] = []

function createRig(opts?: {
  hasWindow?: boolean
  reason?: sw.AutomaticAccountSwitchSkip['reason']
  followup?: Promise<boolean>
  restartFail?: 'create_failed' | 'busy'
  keptOldAccount?: boolean
}) {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({ objective: 'g', coordinatorHandle: 'c', coordinatorPaneKey: 'c:1' })
  const taskId = db.createTask({ spec: 'w', runId: run.id }).id
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 5,
    taskId,
    startOptions: { topology: 'current', agent: 'claude' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: PTY_ID,
    paneKey: PANE_KEY,
    processIncarnation: 'inc-pty-1',
    worktreeId: WT,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  db.markWorkerDispatchReady(dispatch.id)
  const rows = new Map<string, AgentStatusIpcPayload>()
  const ptys = new Map<string, { ptyId: string; incarnationId?: string | null }>([
    [PANE_KEY, { ptyId: PTY_ID, incarnationId: 'inc-pty-1' }]
  ])
  let hasWindow = opts?.hasWindow ?? false,
    muted = false,
    hostAccount = 'acct-a@example.test',
    switchCalls = 0,
    paneAccountReads = 0
  const pushed: { body: string }[] = []
  const desktopEvents: string[] = []
  const bodies: string[] = []
  const readHookRow = (k: string) => rows.get(k) ?? null
  const phaseOf = (k: string) => (rows.get(k)?.state === 'working' ? 'working' : 'done')
  const mover = new move.AutomaticPaneMover({
    isSwitchingEnabled: TRUE,
    continuesAfterUsageLimit: TRUE,
    phaseOf,
    restartRefusalBeforeStop: NULL,
    now: Date.now,
    restartAgentPaneInPlace: async (ptyId) => {
      const pk = [...ptys].find(([, p]) => p.ptyId === ptyId)?.[0] ?? PANE_KEY
      if (opts?.restartFail) {
        if (opts.restartFail === 'create_failed') {
          ptys.delete(pk)
          rows.delete(pk)
        }
        return { ok: false as const, reason: opts.restartFail }
      }
      const next = `${ptyId}-next`
      ptys.set(pk, { ptyId: next, incarnationId: `inc-${next}` })
      rows.delete(pk)
      return {
        ok: true as const,
        ptyId: next,
        ...(opts?.keptOldAccount
          ? { keptOldAccount: true as const }
          : { followupAccepted: opts?.followup ?? Promise.resolve(true) })
      }
    }
  })
  const adapter: sw.AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => 0,
    idle: TRUE,
    stateKey: () => 'claude',
    switch: async ({ cuts }) => {
      switchCalls += 1
      return opts?.reason
        ? { reasons: [{ cut: cuts[0], reason: opts.reason }] }
        : ((hostAccount = 'acct-b@example.test'),
          { ...cuts[0], movedTo: hostAccount, handled: [...cuts] })
    },
    terminal: {
      agents: ['claude'],
      resumes: true,
      hostAccount: () => hostAccount,
      panes: async () => [],
      paneForKey: (k: string) => {
        const p = ptys.get(k)
        return p
          ? {
              paneKey: k,
              agent: 'claude',
              pty: { ...makePty(p.ptyId), incarnationId: p.incarnationId ?? null },
              session: null
            }
          : null
      },
      paneAccount: (p: { pty: { ptyId: string } }) => (
        (paneAccountReads += 1),
        p.pty.ptyId.endsWith('-next') ? 'acct-b@example.test' : 'acct-a@example.test'
      ),
      limit: (row: AgentStatusIpcPayload) =>
        row.mainAgent?.failure?.error === 'rate_limit' ? { resetsAt: NOW + 3_600_000 } : null
    }
  }
  const limit = new TerminalUsageLimit({
    isSwitchingEnabled: TRUE,
    adapters: () => new Map([['claude', adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow,
    readPtyIdentity: (k) => ptys.get(k) ?? null,
    phaseOf,
    readCooldowns: () => undefined,
    setTimer: unrefTimer,
    now: Date.now
  })
  const common = {
    readHookRow,
    setTimer: unrefTimer,
    lookupLimitVerdict: (k: Parameters<TerminalUsageLimit['lookupLimitVerdict']>[0]) =>
      limit.lookupLimitVerdict(k, true)
  }
  const phonePush = new TerminalAgentPhonePush({
    ...common,
    hasWindow: () => hasWindow,
    readNotificationSettings: () => SETTINGS,
    readWorkspaceLabels: () => ({ repoLabel: 'orca', worktreeLabel: 'main' }),
    isWorkspaceMuted: () => muted,
    readOrchestration: () => undefined,
    readTerminalTitle: NULL,
    dispatch: (e) => pushed.push(e),
    onClientEvent: () => NOOP,
    now: Date.now
  })
  const workerStops = new TerminalWorkerTurnStops({
    ...common,
    getDb: () => db,
    getHandle: (k) => ptys.get(k)?.ptyId ?? null,
    getProcessIncarnation: (h) => `inc-${h}`,
    classifyLimit: (r, n) => limit.classifyLimit(r, n),
    readScreen: async (handle) => ({
      handle,
      status: 'running',
      tail: [],
      truncated: false,
      nextCursor: null
    }),
    takeOpenApproval: async () => null,
    markApprovalReported: NOOP,
    isWaitingForMail: FALSE,
    notify: NOOP
  })
  const announced = createAnnouncedNotificationRegistry()
  const limitGate = gate.createTerminalLimitGateState()
  const deliveryService = createNotificationDeliveryService({
    readNotificationSettings: () => SETTINGS,
    findActiveWindow: NULL,
    isWindowVisible: FALSE,
    setTrayAttention: () => desktopEvents.push('tray'),
    isNotificationSupported: TRUE,
    dispatchMobileNotification: () => desktopEvents.push('mobile'),
    readAuthorizationStatus: async () => 'authorized',
    recordDeliveryOutcome: NOOP,
    deliverNative: () => (desktopEvents.push('native'), { delivered: true }),
    platform: 'linux',
    now: Date.now,
    wasRead: announced.wasRead,
    recordAnnounced: (r) =>
      r.notificationId && r.paneKey && announced.record(r.paneKey, r.notificationId, undefined, r)
  })
  const dispatchDesktop = (
    row: AgentStatusIpcPayload,
    ptyId = ptys.get(row.paneKey)?.ptyId,
    matched = false
  ) =>
    gate.dispatchWithLimitGate(
      { id: 1, isDestroyed: FALSE },
      {
        source: 'agent-task-complete',
        notificationId:
          buildAgentNotificationId({
            worktreeId: WT,
            paneKey: row.paneKey,
            stateStartedAt: row.stateStartedAt
          }) ?? undefined,
        worktreeId: WT,
        paneKey: row.paneKey,
        agentType: row.agentType,
        agentState: 'done',
        agentTurnOutcome: 'failure',
        agentStateStartedAt: row.stateStartedAt,
        agentTurnEndedAt: row.mainAgent?.stateStartedAt,
        ...(matched && { localLimitSwitchMatched: true as const }),
        agentPtyId: ptyId
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local routing only reads verdict and mute state from the runtime
      {
        lookupTerminalLimitVerdict: limit.lookupLimitVerdict,
        isWorkspaceNotificationMuted: () => muted
      } as never,
      announced,
      limitGate,
      async (req) => {
        const body = buildAgentFailureNotificationText(
          req,
          (_, fallback) => fallback,
          true,
          (text) => text
        )
        if (body) {
          bodies.push(body)
        }
        return deliveryService.dispatch(req)
      }
    )
  const emit = (c: AgentPaneChange) => (
    limit.observe(c),
    phonePush.observe(c),
    workerStops.observe(c)
  )
  const startAndFail = () => {
    const row = makeRow({ worktreeId: WT, turnStartedAt: NOW - 5_000, turnEndedAt: NOW - 1_000 })
    rows.set(PANE_KEY, {
      ...row,
      state: 'working',
      stateStartedAt: NOW - 2_000,
      mainAgent: { state: 'working', stateStartedAt: NOW - 2_000 }
    })
    emit({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace: WS,
      from: 'rest',
      to: 'working',
      at: NOW - 2_000,
      transition: 'prompt-submitted'
    })
    rows.set(PANE_KEY, row)
    emit(movedToDone())
    return row
  }
  const rig = {
    rows,
    ptys,
    limit,
    workerStops,
    limitGate,
    deliveryService,
    pushed,
    desktopEvents,
    bodies,
    emit,
    startAndFail,
    dispatchDesktop,
    workerReports: () => db.getUnreadRunMailbox(run.id, 20, ['escalation']),
    setHasWindow: (v: boolean) => (hasWindow = v),
    setMuted: (v: boolean) => (muted = v),
    counts: () => ({ switchCalls, paneAccountReads }),
    close: () => (limit.dispose(), db.close())
  }
  activeRigs.push(rig)
  return rig
}

describe('terminal usage-limit alert gate (1472 C)', () => {
  afterEach(() => (activeRigs.splice(0).forEach((r) => r.close()), vi.useRealTimers()))

  it('claims the paired notification once when two windows release the same original hook', async () => {
    const state = gate.createTerminalLimitGateState()
    const announced = createAnnouncedNotificationRegistry()
    const delivered: number[] = []
    const release = (id: number) =>
      gate.dispatchWithLimitGate(
        { id, isDestroyed: FALSE },
        {
          source: 'agent-task-complete',
          agentState: 'done',
          agentTurnOutcome: 'failure',
          agentStateStartedAt: NOW,
          executionHost: 'runtime:paired',
          worktreeId: WT,
          paneKey: PANE_KEY,
          notificationId: 'original'
        },
        undefined,
        announced,
        state,
        async () => {
          delivered.push(id)
          return { delivered: true }
        }
      )
    const results = await Promise.all([release(1), release(2)])
    expect(delivered).toEqual([1])
    expect(results[1].reason).toBe('suppressed-switch')
  })

  it.each(['readiness', 'outer'])(
    'delivers one unconfirmed desktop failure across two windows after %s timeout',
    async (mode) => {
      vi.useFakeTimers().setSystemTime(NOW)
      const wait = async () => ({
        handle: PTY_ID,
        condition: 'tui-idle' as const,
        satisfied: false,
        status: 'running' as const,
        exitCode: null
      })
      const send = vi.fn()
      const followup =
        mode === 'readiness'
          ? deliverTerminalAgentLaunchPrompt({
              runtime: {
                waitForTerminal: wait,
                waitForFreshWorkerComposer: wait,
                sendTerminalAgentPrompt: send,
                subscribeToTerminalData: () => NOOP,
                readLaunchedAgentForeground: async () => 'agent' as const
              },
              freshLaunch: true,
              handle: PTY_ID,
              agent: 'claude',
              text: 'continue'
            })
          : new Promise<boolean>(NOOP)
      const rig = createRig({ hasWindow: true, followup })
      const row = rig.startAndFail()
      await vi.advanceTimersByTimeAsync(95_000)
      if (mode === 'readiness') {
        await expect(followup).resolves.toBe(false)
      }
      const results = await Promise.all([
        rig.dispatchDesktop(row, PTY_ID, true),
        rig.dispatchDesktop(row, PTY_ID, true)
      ])
      expect(results.filter((r) => r.delivered)).toHaveLength(1)
      const sentence =
        "Switched accounts, but couldn't confirm the session continued. Open it to check."
      expect(rig.bodies).toHaveLength(1)
      expect(rig.bodies[0].split(sentence)).toHaveLength(2)
      expect(rig.desktopEvents.filter((e) => e === 'native')).toHaveLength(1)
      expect(rig.counts().switchCalls).toBe(1)
      expect(send).not.toHaveBeenCalled()
      expect((await rig.dispatchDesktop(row, 'unrelated', true)).reason).toBe('suppressed-switch')
      expect(rig.bodies).toHaveLength(1)
    }
  )

  it('suppresses alerts across 65+ stops on fast/slow continuation while keeping bells immediate', async () => {
    vi.useFakeTimers().setSystemTime(NOW)
    const deferred = Promise.withResolvers<boolean>()
    const rig = createRig({ followup: deferred.promise })
    const row = rig.startAndFail()
    for (let i = 2; i <= 67; i++) {
      const k = `t-${i}:l-${i}`
      rig.ptys.set(k, { ptyId: `pty-${i}`, incarnationId: `inc-${i}` })
      rig.rows.set(k, makeRow({ paneKey: k, worktreeId: WT, stateStartedAt: NOW - 500 }))
      rig.limit.observe(movedToDone({ paneKey: k }))
    }
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 100)
    expect(rig.ptys.get(PANE_KEY)?.ptyId).toBe('pty-1-next')
    const pending = rig.dispatchDesktop(row)
    expect([...rig.pushed, ...rig.desktopEvents, ...rig.workerReports()]).toHaveLength(0)
    deferred.resolve(true)
    await vi.advanceTimersByTimeAsync(10)
    expect((await pending).reason).toBe('suppressed-switch')
    expect([...rig.pushed, ...rig.desktopEvents, ...rig.workerReports()]).toHaveLength(0)
    const bell = { source: 'terminal-bell' as const, worktreeId: WT, paneKey: 't:9' }
    expect((await rig.deliveryService.dispatch(bell)).delivered).toBe(true)
  })

  it('releases accurate alerts for unmoved/timeout/post-exit/kept_old_account and blocks stale/muted/read/dup', async () => {
    vi.useFakeTimers().setSystemTime(NOW)
    for (const [reason, expected] of [
      ['no-other-account', 'only have one Claude account saved'],
      ['history-cannot-move', "can't continue on another account"],
      ['stays-on-profile', 'This chat stays on']
    ] as const) {
      const rig = createRig({ reason })
      const row = rig.startAndFail()
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 10)
      expect(rig.pushed[0].body).toContain(expected)
      expect(rig.pushed[0].body).not.toContain('example.test')
      expect(JSON.parse(rig.workerReports()[0].payload ?? '{}').error).toContain(expected)
      expect((await rig.dispatchDesktop(row)).reason).toBe('suppressed-switch')
    }
    const tRig = createRig({ followup: new Promise(NOOP) })
    tRig.startAndFail()
    tRig.emit({
      kind: 'seeded',
      paneKey: PANE_KEY,
      workspace: WS,
      phase: 'working',
      at: NOW + 100,
      fromTitle: true
    })
    tRig.emit({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace: WS,
      from: 'rest',
      to: 'working',
      at: NOW + 120,
      transition: 'prompt-submitted'
    })
    await vi.advanceTimersByTimeAsync(move.TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS + 10)
    expect(tRig.pushed[0].body).toContain(
      "Switched accounts, but couldn't confirm the session continued. Open it to check."
    )
    expect(tRig.workerReports()).toHaveLength(1)
    tRig.emit(movedToDone({ at: NOW + 200 }))
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 10)
    expect(tRig.pushed).toHaveLength(1)
    for (const opts of [{ restartFail: 'create_failed' as const }, { keptOldAccount: true }]) {
      const rig = createRig(opts)
      rig.startAndFail()
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 10)
      expect([rig.pushed.length, rig.workerReports().length]).toEqual([1, 1])
    }
    const d1 = Promise.withResolvers<boolean>()
    const gRig = createRig({ hasWindow: true, followup: d1.promise })
    const row = gRig.startAndFail()
    const origPty = gRig.ptys.get(PANE_KEY)?.ptyId
    const ack = (executionHostId: 'local' | 'ssh:1') => ({
      worktree: {
        workspaceId: WT,
        executionHostId,
        wslDistro: null,
        workspaceKind: 'git-worktree' as const
      },
      reads: []
    })
    const spy = vi.fn()
    gRig.limitGate.readWaiters.add(spy)
    gate.noteLocalAttentionRead(gRig.limitGate, ack('ssh:1'))
    gRig.limitGate.readWaiters.delete(spy)
    expect(spy).not.toHaveBeenCalled()
    const readRes = gRig.dispatchDesktop(row, origPty)
    gate.noteLocalAttentionRead(gRig.limitGate, ack('local'))
    d1.resolve(false)
    expect((await readRes).reason).toBe('already-read')
    gRig.setMuted(true)
    expect((await gRig.dispatchDesktop(row, origPty)).reason).toBe('host-muted')
    gRig.setMuted(false)
    gRig.ptys.set(PANE_KEY, { ptyId: 'pty-other', incarnationId: 'inc-other' })
    expect((await gRig.dispatchDesktop(row, origPty)).reason).toBe('suppressed-switch')
  })

  it('handles host handoff, concurrent windows, paired RPC abort/reconnect, restored row, zero probes, and O(N) pruning', async () => {
    vi.useFakeTimers().setSystemTime(NOW)
    const deferred = Promise.withResolvers<boolean>()
    const rig = createRig({ followup: deferred.promise })
    const row = rig.startAndFail()
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 10)
    rig.setHasWindow(true)
    const ac = new AbortController()
    const rt = {
      lookupTerminalLimitVerdict: rig.limit.lookupLimitVerdict,
      hasAuthoritativeDesktopWindow: FALSE
    }
    const arg = {
      worktreeId: WT,
      paneKey: PANE_KEY,
      ptyId: 'pty-1-next',
      stateStartedAt: row.stateStartedAt
    }
    const query = (signal?: AbortSignal) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the status handler uses only the two runtime methods above and signal
      rpcMethod.handler(arg, { runtime: rt, signal } as never)
    const aborted = query(ac.signal)
    ac.abort()
    expect(await aborted).toEqual({ status: 'suppressed' })
    const [w1, w2] = [rig.dispatchDesktop(row), rig.dispatchDesktop(row)]
    deferred.resolve(false)
    await vi.advanceTimersByTimeAsync(10)
    expect((await Promise.all([w1, w2])).filter((r) => r.delivered)).toHaveLength(1)
    expect(rig.pushed).toHaveLength(0)
    const before = rig.counts()
    expect(await query()).toMatchObject({
      status: 'deliver',
      mobileDeliveredByHost: true
    })
    expect(rig.counts()).toEqual(before)
    const rDef = Promise.withResolvers<boolean>()
    const rRig = createRig({ followup: rDef.promise })
    const rRow = makeRow({ worktreeId: WT })
    rRig.rows.set(PANE_KEY, rRow)
    rRig.limit.observe({
      kind: 'seeded',
      paneKey: PANE_KEY,
      workspace: WS,
      phase: 'done',
      at: rRow.stateStartedAt
    })
    const waitingReport = rRig.workerStops.reportRestingPane(PANE_KEY, false)
    await vi.advanceTimersByTimeAsync(10)
    expect(rRig.workerReports()).toHaveLength(0)
    rDef.resolve(true)
    await waitingReport
    expect(rRig.workerReports()).toHaveLength(0)
    for (const n of [100, 1_000]) {
      const [map, settled] = [new Map<string, TerminalOutcomeEntry>(), new Set<string>()]
      let reads = 0
      const readRow = (k: string) => ((reads += 1), makeRow({ paneKey: k, stateStartedAt: NOW }))
      for (let i = 0; i < n; i++) {
        const k = `p:${i}`
        const promise = Promise.resolve({ outcome: 'unmoved' as const })
        map.set(k, { stateStartedAt: NOW, turnEndedAt: NOW, promise })
        settleTerminalOutcomeKey(map, settled, k, promise, readRow)
      }
      expect(reads).toBeLessThanOrEqual(2 * n)
      expect(map.size).toBe(n)
    }
  })
})
