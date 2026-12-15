import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { buildAgentNotificationId } from '../../../../shared/agent-status/presentation/agent-notification-id'
import { AGENT_DONE_QUIET_MS } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import {
  createTerminalLimitGateState,
  gateTerminalLimitNotification
} from '../../../ipc/notifications/terminal-limit-notification-gate'
import { createAnnouncedNotificationRegistry } from '../../../notifications/announced-notification-registry'
import { createNotificationDeliveryService } from '../../../notifications/notification-delivery-service'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter
} from '../../../providers/accounts/automatic-switch-adapter'
import { unrefTimer } from '../../construction/orca-runtime-terminal-worker-restart-resume'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { TerminalAgentPhonePush } from '../../push/notifications/terminal-agent-phone-push'
import { TERMINAL_QUERY_METHODS } from '../../rpc/methods/terminal/terminal-query-methods'
import {
  AutomaticPaneMover,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
} from '../../session-lifecycle/projection/automatic-pane-move'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  NOW,
  PANE_KEY,
  PTY_ID,
  makePty,
  makeRow,
  movedToDone
} from './terminal-usage-limit.test-fixture'

const WT = 'wt-1'
const WS = { worktreeId: WT, sshHostId: null }
const NOOP = () => {}
const NULL = () => null
const FALSE = () => false
const TRUE = () => true
const SETTINGS = {
  enabled: true,
  agentTaskComplete: true,
  terminalBell: true,
  suppressWhenFocused: false,
  mutedNotificationSourceIds: [],
  notifyHiddenWorkspaces: true
} as never
const rpcMethod = TERMINAL_QUERY_METHODS.find((m) => m.name === 'terminal.limitSwitchStatus')!
const activeRigs: { close(): void }[] = []

function createRig(opts?: {
  hasWindow?: boolean
  switchResult?: () => Promise<AutomaticAccountSwitchResult | undefined>
  followup?: Promise<boolean>
  restartFail?: 'create_failed' | 'busy'
}) {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({ objective: 'g', coordinatorHandle: 'c', coordinatorPaneKey: 'c:1' })
  const task = db.createTask({ spec: 'w', runId: run.id })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 5,
    taskId: task.id,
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
  let hasWindow = opts?.hasWindow ?? false
  let muted = false
  let hostAccount: string | null = 'acct-a@example.test'
  let switchCalls = 0
  let paneAccountReads = 0
  const pushed: unknown[] = []
  const desktopMobile: unknown[] = []
  const nativeDelivered: { body: string }[] = []
  const trayAttention: boolean[] = []
  const readHookRow = (k: string) => rows.get(k) ?? null
  const phaseOf = (k: string) => (rows.get(k)?.state === 'working' ? 'working' : 'done')

  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: TRUE,
    continuesAfterLimit: TRUE,
    continuesAfterUsageLimit: TRUE,
    phaseOf,
    restartRefusalBeforeStop: NULL,
    now: Date.now,
    restartAgentPaneInPlace: async (ptyId) => {
      if (opts?.restartFail) {
        if (opts.restartFail === 'create_failed') {
          ptys.delete(PANE_KEY)
          rows.delete(PANE_KEY)
        }
        return { ok: false as const, reason: opts.restartFail }
      }
      const next = `${ptyId}-next`
      ptys.set(PANE_KEY, { ptyId: next, incarnationId: `inc-${next}` })
      rows.delete(PANE_KEY)
      return {
        ok: true as const,
        ptyId: next,
        followupAccepted: opts?.followup ?? Promise.resolve(true)
      }
    }
  } as never)

  const adapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => 0,
    idle: () => [],
    stateKey: () => 'claude',
    switch: async ({ cuts }: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
      switchCalls += 1
      if (opts?.switchResult) {
        return opts.switchResult()
      }
      hostAccount = 'acct-b@example.test'
      return { ...cuts[0], movedTo: 'acct-b@example.test', handled: [...cuts] }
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
  } as unknown as AutomaticSwitchAdapter

  const limit = new TerminalUsageLimit({
    isSwitchingEnabled: TRUE,
    adapters: () => new Map([['claude', adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () =>
      ({ kind: 'managed', accountId: 'acct-a@example.test', home: '/tmp/a' }) as never,
    readHookRow,
    readPtyIdentity: (k) => ptys.get(k) ?? null,
    phaseOf,
    readCooldowns: () => undefined,
    setTimer: unrefTimer,
    now: Date.now
  })
  const phonePush = new TerminalAgentPhonePush({
    hasWindow: () => hasWindow,
    readNotificationSettings: () => SETTINGS,
    readWorkspaceLabels: () => ({ repoLabel: 'orca', worktreeLabel: 'main' }),
    isWorkspaceMuted: () => muted,
    readOrchestration: () => undefined,
    readTerminalTitle: NULL,
    readHookRow,
    lookupLimitVerdict: (k) => limit.lookupLimitVerdict(k, true),
    dispatch: (e) => pushed.push(e),
    onClientEvent: () => NOOP,
    setTimer: unrefTimer,
    now: Date.now
  })
  const workerStops = new TerminalWorkerTurnStops({
    getDb: () => db,
    getHandle: (k) => ptys.get(k)?.ptyId ?? null,
    getProcessIncarnation: (h) => `inc-${h}`,
    readHookRow,
    lookupLimitVerdict: (k) => limit.lookupLimitVerdict(k, true),
    classifyLimit: (r, n) => limit.classifyLimit(r, n),
    readScreen: async () => ({ lines: [], cursor: 0 }) as never,
    setTimer: unrefTimer,
    takeOpenApproval: async () => null,
    markApprovalReported: NOOP,
    isWaitingForMail: FALSE,
    notify: NOOP
  })
  const announced = createAnnouncedNotificationRegistry()
  const limitGate = createTerminalLimitGateState()
  const deliveryService = createNotificationDeliveryService({
    readNotificationSettings: () => SETTINGS,
    findActiveWindow: NULL,
    isWindowVisible: FALSE,
    setTrayAttention: (a) => trayAttention.push(a),
    isNotificationSupported: TRUE,
    dispatchMobileNotification: (e) => desktopMobile.push(e),
    readAuthorizationStatus: async () => 'authorized',
    recordDeliveryOutcome: NOOP,
    deliverNative: (_r, o) => (nativeDelivered.push({ body: o.body }), { delivered: true }),
    platform: 'linux',
    now: Date.now,
    wasRead: announced.wasRead,
    recordAnnounced: (r) =>
      r.notificationId && r.paneKey && announced.record(r.paneKey, r.notificationId, undefined, r)
  })
  const dispatchDesktop = async (row: AgentStatusIpcPayload, ptyId = PTY_ID) => {
    const notificationId =
      buildAgentNotificationId({
        worktreeId: WT,
        paneKey: row.paneKey,
        stateStartedAt: row.stateStartedAt
      }) ?? undefined
    const gated = await gateTerminalLimitNotification(
      { id: 1, isDestroyed: FALSE },
      {
        source: 'agent-task-complete',
        notificationId,
        worktreeId: WT,
        paneKey: row.paneKey,
        agentType: row.agentType,
        agentState: 'done',
        agentTurnOutcome: 'failure',
        agentStateStartedAt: row.stateStartedAt,
        agentTurnEndedAt: row.mainAgent?.stateStartedAt,
        agentPtyId: ptyId
      },
      {
        lookupTerminalLimitVerdict: limit.lookupLimitVerdict,
        isWorkspaceNotificationMuted: () => muted
      } as never,
      announced,
      limitGate
    )
    return gated.proceed ? deliveryService.dispatch(gated.request) : gated.result
  }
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
    announced,
    limitGate,
    deliveryService,
    pushed,
    desktopMobile,
    nativeDelivered,
    trayAttention,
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

  it('suppresses channels and worker report on accepted continuation across 65+ stops while keeping bells immediate', async () => {
    vi.useFakeTimers().setSystemTime(NOW)
    const deferred = Promise.withResolvers<boolean>()
    const rig = createRig({ followup: deferred.promise })
    const row = rig.startAndFail()
    for (let i = 2; i <= 67; i++) {
      const k = `tab-${i}:leaf-${i}`
      rig.ptys.set(k, { ptyId: `pty-${i}`, incarnationId: `inc-${i}` })
      rig.rows.set(k, makeRow({ paneKey: k, worktreeId: WT, stateStartedAt: NOW - 500 }))
      rig.limit.observe(movedToDone({ paneKey: k }))
    }
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 100)
    const pending = rig.dispatchDesktop(row)
    expect([...rig.pushed, ...rig.trayAttention, ...rig.workerReports()]).toHaveLength(0)
    deferred.resolve(true)
    await vi.advanceTimersByTimeAsync(10)
    expect(await pending).toEqual({ delivered: false, reason: 'suppressed-switch' })
    expect([
      ...rig.pushed,
      ...rig.desktopMobile,
      ...rig.nativeDelivered,
      ...rig.workerReports()
    ]).toHaveLength(0)
    expect(
      (
        await rig.deliveryService.dispatch({
          source: 'terminal-bell',
          worktreeId: WT,
          paneKey: 't:9'
        })
      ).delivered
    ).toBe(true)
  })

  it.each([
    ['no-other-account', 'only have one Claude account saved'],
    ['history-cannot-move', "can't continue on another account"],
    ['stays-on-profile', 'This chat stays on']
  ] as const)(
    'releases one accurate alert and worker report on %s without credential leaks',
    async (reason, expected) => {
      vi.useFakeTimers().setSystemTime(NOW)
      const rig = createRig({
        switchResult: async () => ({ reasons: [{ cut: {} as never, reason }] })
      })
      const row = rig.startAndFail()
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 10)
      expect((rig.pushed[0] as { body: string }).body).toContain(expected)
      expect((rig.pushed[0] as { body: string }).body).not.toContain('example.test')
      expect(JSON.parse(rig.workerReports()[0].payload ?? '{}').error).toContain(expected)
      expect(await rig.dispatchDesktop(row)).toEqual({
        delivered: false,
        reason: 'suppressed-switch'
      })
    }
  )

  it('delivers timeout and post-exit failure, preserves title-only startup, and suppresses duplicate/mute/read/unrelated incarnation', async () => {
    vi.useFakeTimers().setSystemTime(NOW)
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
    await vi.advanceTimersByTimeAsync(TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS + 10)
    expect((tRig.pushed[0] as { body: string }).body).toContain(
      "Switched accounts, but couldn't confirm the session continued. Open it to check."
    )
    expect(tRig.workerReports()).toHaveLength(1)
    tRig.emit(movedToDone({ at: NOW + 200 }))
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 10)
    expect(tRig.pushed).toHaveLength(1)

    const eRig = createRig({ restartFail: 'create_failed' })
    eRig.startAndFail()
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 10)
    expect([eRig.pushed.length, eRig.workerReports().length]).toEqual([1, 1])

    const d1 = Promise.withResolvers<boolean>()
    const gRig = createRig({ hasWindow: true, followup: d1.promise })
    const row = gRig.startAndFail()
    const readRes = gRig.dispatchDesktop(row)
    gRig.limitGate.readWaiters.forEach((fn) => fn(PANE_KEY))
    d1.resolve(false)
    expect(await readRes).toEqual({ delivered: false, reason: 'already-read' })
    gRig.setMuted(true)
    expect(await gRig.dispatchDesktop(row)).toEqual({ delivered: false, reason: 'host-muted' })
    gRig.setMuted(false)
    gRig.ptys.set(PANE_KEY, { ptyId: 'pty-other', incarnationId: 'inc-other' })
    expect(await gRig.dispatchDesktop(row)).toEqual({
      delivered: false,
      reason: 'suppressed-switch'
    })
  })

  it('handles host handoff, concurrent windows, paired RPC abort/reconnect, restored row, and zero extra probes', async () => {
    vi.useFakeTimers().setSystemTime(NOW)
    const deferred = Promise.withResolvers<boolean>()
    const rig = createRig({ followup: deferred.promise })
    const row = rig.startAndFail()
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + 10)
    rig.setHasWindow(true)
    const ac = new AbortController()
    const rpcCtx = {
      runtime: {
        lookupTerminalLimitVerdict: rig.limit.lookupLimitVerdict,
        hasAuthoritativeDesktopWindow: () => false
      },
      signal: ac.signal
    }
    const rpcArg = {
      worktreeId: WT,
      paneKey: PANE_KEY,
      ptyId: PTY_ID,
      stateStartedAt: row.stateStartedAt
    }
    const aborted = rpcMethod.handler(rpcArg, rpcCtx as never)
    ac.abort()
    expect(await aborted).toEqual({ status: 'suppressed' })
    const [w1, w2] = [rig.dispatchDesktop(row), rig.dispatchDesktop(row)]
    deferred.resolve(false)
    await vi.advanceTimersByTimeAsync(10)
    expect((await Promise.all([w1, w2])).filter((r) => r.delivered)).toHaveLength(1)
    expect(rig.pushed).toHaveLength(0)
    const before = rig.counts()
    expect(
      await rpcMethod.handler(rpcArg, { ...rpcCtx, signal: undefined } as never)
    ).toMatchObject({ status: 'deliver', mobileDeliveredByHost: true })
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
  })
})
