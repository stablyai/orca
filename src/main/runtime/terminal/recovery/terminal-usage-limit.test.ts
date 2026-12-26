import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { GOOD_PANE, PANE } from '../../../agent-hooks/server/testing/server.test-fixtures'
import type { Store } from '../../../persistence/loading-store/store'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { initTelemetry, shutdownTelemetry } from '../../../telemetry/client'
import { validate } from '../../../telemetry/validator'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readWorkerPresence } from '../../orchestration/db/worker-presence/worker-presence-store'
import { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { createClaudeAutomaticTerminalAdapter } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import { AgentTerminalLaunches } from '../launch/agent-terminal-launches'
import {
  createClaudeHookGate,
  makeMoverTestDouble,
  makeOnwardTestAdapter,
  type AccountPane
} from './terminal-usage-limit-gate.test-fixture'
import {
  makeCompletedTurn,
  makeEarlyLimit,
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  NOW,
  observeLimitThenMove,
  PANE_KEY,
  PTY_ID
} from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

type CapturedTelemetry = { event: string; properties: Record<string, unknown> }
const { capturedTelemetry } = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  const captured: CapturedTelemetry[] = []
  return { capturedTelemetry: captured }
})

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.5.0',
    isPackaged: () => false,
    getPath: tmpdir
  }),
  hasAppEnvironment: () => true
}))
vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture = (msg: CapturedTelemetry) => void capturedTelemetry.push(msg)
    optIn = () => Promise.resolve()
    optOut = () => Promise.resolve()
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))

function makeClaudeHarness(options?: {
  row?: AgentStatusIpcPayload | null
  switchingEnabled?: boolean
  continuesAfterLimit?: boolean
  after?: number
  hostAccount?: string | null
  paneAccount?: string | null | undefined
  cooldowns?: Record<string, number>
  cannotFollow?: boolean
  followup?: { deliver: (handle: string) => Promise<boolean>; adopted?: boolean }
  laterPaneRestart?: Promise<void>
  switchImpl?: (
    cuts: readonly AutomaticAccountSwitchCut[]
  ) => Promise<AutomaticAccountSwitchResult | undefined>
}) {
  let hostAccount = options?.hostAccount !== undefined ? options.hostAccount : 'acc-a'
  const paneAccount = options && 'paneAccount' in options ? options.paneAccount : 'acc-a'
  const pty = makePty()
  const row = options && 'row' in options ? options.row : makeRow()
  const pane: AutomaticSwitchTerminalPane = {
    agent: 'claude',
    pty,
    paneKey: PANE_KEY,
    session: { key: 'session_id', id: 'sess-1', transcriptPath: '/tmp/a/projects/x/sess-1.jsonl' },
    ...(options?.cannotFollow ? { cannotFollow: true } : {})
  }
  let currentPane = pane
  let currentPaneAccount = paneAccount
  const laterPane = { ...pane, paneKey: 'tab-2:leaf-2', pty: makePty('pty-2'), session: null }
  const snapshotReads = vi.fn(() => ({
    accounts: [],
    activeAccountId: hostAccount,
    systemDefaultDir: '/tmp/sys',
    accountDirs: { 'acc-a': '/tmp/a', 'acc-b': '/tmp/b' }
  }))
  let cooldowns = options?.cooldowns
  const realClaude = createClaudeAutomaticTerminalAdapter(
    makeMockRuntime(pty, {
      accounts: {
        getClaudeAccountsSnapshot: () => snapshotReads()
      },
      store: () => ({
        getSettings: () => ({
          activeClaudeManagedAccountId: hostAccount,
          accountCooldowns: { claude: cooldowns }
        }),
        updateSettings: (patch) => {
          cooldowns = patch.accountCooldowns?.claude
        }
      }),
      listClaudePanes: () => [{ pty, session: pane.session }],
      claudePaneOf: () => ({ pty, session: pane.session }),
      getAgentStatusRowsForPane: () => (row ? [row] : [])
    })
  )

  const restarted: { ptyId: string; followupPrompt?: string }[] = []
  const paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    continuesAfterUsageLimit: () => options?.continuesAfterLimit ?? true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, s) => {
      if (ptyId === laterPane.pty.ptyId && options?.laterPaneRestart) {
        await options.laterPaneRestart
        return { ok: false, reason: 'busy' }
      }
      restarted.push({ ptyId, followupPrompt: s.followupPrompt })
      const nextPtyId = `${ptyId}-next`
      currentPane = { ...currentPane, pty: makePty(nextPtyId) }
      const followup = s.followupPrompt ? Promise.withResolvers<boolean>() : undefined
      if (followup && s.followupPrompt) {
        const startupFollowup = {
          agent: s.agent,
          prompt: s.followupPrompt,
          onSettled: followup.resolve
        }
        Reflect.apply(
          AgentTerminalLaunches.prototype.deliverFollowup,
          { host: { deliverStartupFollowup: options?.followup?.deliver ?? (async () => true) } },
          [{ handle: nextPtyId }, { startupFollowup }, options?.followup?.adopted ?? false]
        )
      }
      return { ok: true, ptyId: nextPtyId, followupAccepted: followup?.promise }
    }
  })
  const paneAccountSpy = vi.fn((candidate: AutomaticSwitchTerminalPane) =>
    candidate.pty.ptyId === currentPane.pty.ptyId ? currentPaneAccount : paneAccount
  )
  const hostAccountSpy = vi.fn(() => hostAccount)
  const terminalAdapter = {
    ...realClaude,
    panes: async () => (options?.laterPaneRestart ? [currentPane, laterPane] : [currentPane]),
    paneForKey: (key: string) => (key === row?.paneKey ? { ...currentPane, paneKey: key } : null),
    paneAccount: paneAccountSpy,
    hostAccount: hostAccountSpy,
    paneStillMoves: () => true,
    noteRestarted: (_ptyId: string, nextAccount: string | null | undefined) => {
      currentPaneAccount = nextAccount
    }
  }
  const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
    if (options?.switchImpl) {
      return options.switchImpl(req.cuts)
    }
    hostAccount = 'acc-b'
    return { ...req.cuts[0], movedTo: 'Account B' }
  })
  const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
    [
      'claude',
      {
        provider: 'claude',
        label: 'Claude',
        after: () => options?.after ?? 0,
        idle: () => true,
        stateKey: () => 'k',
        terminal: terminalAdapter,
        switch: switchSpy
      }
    ]
  ])
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    adapters: () => adapters,
    paneMover: () => paneMover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () => (currentPane.pty.ptyId === PTY_ID ? (row ?? null) : null),
    phaseOf: () => 'done',
    readCooldowns: () => cooldowns,
    now: () => NOW
  })
  return {
    trigger,
    paneMover,
    cooldowns: () => cooldowns,
    currentPtyId: () => currentPane.pty.ptyId,
    switchSpy,
    restarted,
    snapshotReads,
    paneAccountSpy,
    hostAccountSpy,
    setHostAccount: (next: string | null) => {
      hostAccount = next
    }
  }
}

describe('TerminalUsageLimit', () => {
  it.each(['restore', 'drag'])('continues once on reattach after %s', async (scenario) => {
    const row = makeEarlyLimit()
    const fresh = makeClaudeHarness({ row })
    if (scenario === 'drag') {
      fresh.switchSpy.mockImplementationOnce(async () => {
        row.paneKey = PANE_KEY.replace('tab-1:', 'tab-2:')
        return undefined
      })
      fresh.trigger.observe(movedToDone())
      await fresh.trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
    }
    fresh.trigger.reconcileHydratedPane(row.paneKey)
    fresh.trigger.reconcileHydratedPane(row.paneKey)
    expect(await fresh.trigger.awaitLimitSwitch(row.paneKey, row.stateStartedAt)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(fresh.restarted).toHaveLength(1)
    const completed = makeCompletedTurn(CONTINUE_PROMPT)
    const again = makeClaudeHarness({ row: completed })
    again.trigger.reconcileHydratedPane(PANE_KEY)
    expect(again.trigger.awaitLimitSwitch(PANE_KEY, completed.stateStartedAt)).toBeNull()
  })

  it.each(['early', 'refused', 'timeout', 'adopted', 'accepted', 'off', 'queued', 'hook', 'title'])(
    'reports the original worker stop when continuation fails before a new turn (%s)',
    async (delivery) => {
      const early = delivery === 'early'
      if (!early) {
        vi.useFakeTimers()
      }
      const db = new OrchestrationDb(':memory:')
      try {
        const row = early ? makeEarlyLimit() : makeRow()
        const continuations: string[] = []
        const laterPane = delivery === 'queued' ? Promise.withResolvers<void>() : null
        const titleTurn = delivery === 'title'
        const heldRefusal =
          titleTurn || delivery === 'hook' ? Promise.withResolvers<boolean>() : null
        const accepts = delivery === 'accepted' || laterPane !== null
        let replacementRow: AgentStatusIpcPayload | null = null
        const h = makeClaudeHarness({
          row,
          switchImpl: early ? async () => undefined : undefined,
          continuesAfterLimit: delivery !== 'off',
          laterPaneRestart: laterPane?.promise,
          followup: {
            adopted: delivery === 'adopted',
            deliver: (handle) => {
              if (accepts) {
                continuations.push(handle)
              }
              return delivery === 'timeout'
                ? new Promise<boolean>(() => {})
                : (heldRefusal?.promise ?? Promise.resolve(accepts))
            }
          }
        })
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
          getDb: () => db,
          getHandle: h.currentPtyId,
          getProcessIncarnation: (handle) => `incarnation:${handle}`,
          readHookRow: () => (h.currentPtyId() === PTY_ID ? row : replacementRow),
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
        if (early) {
          await withTelemetryCapture(true, async () => {
            await observeLimitThenMove(row, h.trigger, (change) => stops.observe(change))
            expect(capturedTelemetry.map((e) => e.event)).toEqual([
              'automatic_account_switch_limit_reached',
              'automatic_account_switch_attempt'
            ])
            expect(reports().map(({ payload }) => JSON.parse(payload ?? '{}').failureKind)).toEqual(
              ['usageLimitReached']
            )
            expect(readWorkerPresence(db, dispatch.id)?.fence).toBe(`incarnation:${PTY_ID}:${NOW}`)
          })
          return
        }
        const end = movedToDone()
        h.trigger.observe(end)
        stops.observe(end)
        const outcome = h.trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
        if (delivery === 'timeout') {
          await vi.advanceTimersByTimeAsync(89_999)
          expect(h.currentPtyId()).toBe('pty-1-next')
          expect(reports()).toHaveLength(0)
          await vi.advanceTimersByTimeAsync(1)
        }
        if (laterPane) {
          await vi.advanceTimersByTimeAsync(90_001)
          laterPane.resolve()
        }
        if (heldRefusal) {
          await vi.advanceTimersByTimeAsync(0)
          if (titleTurn) {
            const working: AgentPaneChange = {
              ...end,
              kind: 'seeded',
              phase: 'working',
              fromTitle: true
            }
            h.trigger.observe(working)
            stops.observe(working)
          } else {
            replacementRow = makeRow({ state: 'working', stateStartedAt: NOW, turnStartedAt: NOW })
          }
          heldRefusal.resolve(false)
        }
        expect(await outcome).toEqual(
          titleTurn ? { outcome: 'superseded' } : { outcome: 'moved', continued: accepts }
        )
        await vi.advanceTimersByTimeAsync(0)
        expect(continuations).toEqual(accepts ? ['pty-1-next'] : [])
        const reportExpected = !accepts && !heldRefusal
        const failures = reports().map(({ payload }) => JSON.parse(payload ?? '{}').failureKind)
        expect(failures).toEqual(reportExpected ? ['usageLimitReached'] : [])
        if (reportExpected) {
          expect(readWorkerPresence(db, dispatch.id)?.fence).toBe(
            `incarnation:${PTY_ID}:${row.stateStartedAt}`
          )
        }
      } finally {
        db.close()
        vi.useRealTimers()
      }
    }
  )

  it('keeps a restored pane in place when its refusal predates a manual switch', async () => {
    const manualFloor = makeClaudeHarness({
      hostAccount: 'acc-b',
      paneAccount: 'acc-a',
      after: NOW,
      cooldowns: { 'acc-a': NOW + 3600_000 }
    })
    manualFloor.trigger.observe({
      kind: 'seeded',
      paneKey: PANE_KEY,
      workspace: { worktreeId: 'wt-1', sshHostId: null },
      phase: 'done',
      at: NOW
    })
    expect(await manualFloor.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
      outcome: 'unmoved'
    })
    expect(manualFloor.switchSpy).not.toHaveBeenCalled()
    expect(manualFloor.restarted).toEqual([])
  })
})

const REFUSED_ORG = 'API Error: 403 This conversation belongs to another organization.'
const LOGIN_EXPIRED = 'Login expired · Please run /login'

async function withTelemetryCapture(
  optedIn: boolean,
  run: (continued: () => CapturedTelemetry[]) => Promise<void>
): Promise<void> {
  for (const k of ['DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED', 'CI', 'GITHUB_ACTIONS']) {
    vi.stubEnv(k, undefined)
  }
  capturedTelemetry.length = 0
  const defaults = getDefaultSettings('/tmp')
  let settings: GlobalSettings = {
    ...defaults,
    telemetry: {
      ...defaults.telemetry,
      installId: '11111111-1111-4111-8111-111111111111',
      optedIn,
      existedBeforeTelemetryRelease: false
    }
  }
  const storeObj = {
    getSettings: () => settings,
    updateSettings: (p: Partial<GlobalSettings>) => void (settings = { ...settings, ...p }),
    getActivityBarPosition: () => 'left' as const
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Store test double for telemetry capture
  const store = storeObj as unknown as Store
  const starts: (() => void)[] = []
  initTelemetry(store, (fn) => (starts.push(fn), () => {}))
  starts[0]?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  try {
    await run(() =>
      capturedTelemetry.filter((e) => e.event === 'automatic_account_switch_continued')
    )
  } finally {
    await shutdownTelemetry()
    vi.unstubAllEnvs()
  }
}

describe('TerminalUsageLimit Claude refusal and onward gate', () => {
  it('binds the first prompt hook after accepting a resumed launch before its working report', async () => {
    for (const { message, worker } of [
      { message: 'Please run /login · API Error: 401 OAuth token has expired' },
      { message: 'OAuth token revoked · Please run /login' },
      { message: 'API Error: 403 QA policy refuses this conversation' },
      { message: 'Please run /login · API Error: 401 OAuth token has expired', worker: true }
    ]) {
      await withTelemetryCapture(true, async (events) => {
        const g = await createClaudeHookGate()
        try {
          await g.triggerQuotaOnA(PANE)
          g.launchReplacement(PANE, worker)
          await g.accept(PANE)
          const refused = message.startsWith('API Error')
          const resume = () => g.post(PANE, { hook_event_name: 'SessionStart', source: 'resume' })
          if (refused) {
            await resume()
          }
          g.reportWorking()
          if (!refused) {
            await resume()
          }
          if (worker) {
            const resumeRow = g.detector.latestRow(PANE)
            expect(resumeRow?.sessionBoundary).toBe(true)
            expect(resumeRow?.launchToken).toBeUndefined()
          }
          await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: CONTINUE_PROMPT })
          await g.stopAuth(PANE, message)
          expect(g.moves).toEqual(refused ? ['1:acc-b'] : ['1:acc-b', '1:acc-c'])
          expect(events().filter((e) => e.properties.reason === 'request_refused')).toHaveLength(
            refused ? 1 : 0
          )
        } finally {
          g.cleanup()
        }
      })
    }
  })

  it('continues on C once for proved sign-out after resume/prompt before acceptance and ignores late old stops', async () => {
    await withTelemetryCapture(true, async (events) => {
      const g = await createClaudeHookGate()
      try {
        await g.triggerQuotaOnA(PANE)
        await g.followupAndAccept(PANE, 0)
        await g.stopAuth(PANE, LOGIN_EXPIRED, {
          oldProcess: true,
          promptId: '11111111-1111-4111-8111-111111111111'
        })
        expect(g.moves).toEqual(['1:acc-b'])
        await g.stopAuth(PANE, LOGIN_EXPIRED)
        expect(g.moves).toEqual(['1:acc-b', '1:acc-c'])
        expect(g.switches).toEqual([
          { paneKey: PANE, onward: false, hop: 0 },
          { paneKey: PANE, onward: true, hop: 1 }
        ])
        await g.followupAndAccept(PANE, 1)
        await g.stopAuth(PANE, REFUSED_ORG)
        await g.stopAuth(PANE, REFUSED_ORG)
        expect(g.moves).toEqual(['1:acc-b', '1:acc-c'])
        const failed = events().filter((e) => e.properties.result === 'failed_other')
        expect(failed).toHaveLength(1)
        expect(failed[0]!.properties).toMatchObject({
          provider: 'claude',
          surface: 'terminal',
          hop: 1,
          result: 'failed_other',
          reason: 'request_refused'
        })
        expect(failed[0]!.properties.recover_ms_bucket).toBeUndefined()
      } finally {
        g.cleanup()
      }
    })
  })

  it('keeps B on refusal, emits one strict telemetry event (none on opt-out), and reports worker once', async () => {
    const cases: [string, 'request_refused' | 'upstream_error' | 'auth_unconfirmed'][] = [
      [`Please run /login · ${REFUSED_ORG}`, 'request_refused'],
      ['API Error: 403 Just a moment', 'request_refused'],
      [
        'Your organization has disabled API key authentication · Run /login to sign in with your claude.ai account',
        'request_refused'
      ],
      ['API Error: 403 <!DOCTYPE html><html>Just a moment</html>', 'upstream_error'],
      ['Invalid API key · Fix external API key', 'auth_unconfirmed']
    ]
    for (const [idx, [message, expectedReason]] of cases.entries()) {
      await withTelemetryCapture(true, async (events) => {
        const g = await createClaudeHookGate()
        const db = idx === 0 ? new OrchestrationDb(':memory:') : null
        try {
          await g.triggerQuotaOnA(PANE)
          let runId = ''
          if (db) {
            const run = db.runs.createRun({
              objective: 'verify refusal report',
              coordinatorHandle: 'coordinator',
              coordinatorPaneKey: 'coordinator-tab:coordinator-leaf'
            })
            runId = run.id
            const task = db.tasks.createTask({ spec: 'run work', runId })
            const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
              creator: { kind: 'system' },
              maxDepth: 10,
              taskId: task.id,
              startOptions: { topology: 'current', agent: 'claude' }
            })
            const handle = () => g.panes.get(PANE)!.pty.ptyId
            db.workerAuthority.prepareStartingWorkerAuthority({
              dispatchId: dispatch.id,
              handle: handle(),
              paneKey: PANE,
              processIncarnation: `inc:${handle()}`,
              worktreeId: 'wt-1',
              terminalOwnership: 'created',
              effects: [],
              setupState: 'not_applicable'
            })
            db.workerDispatches.markWorkerDispatchReady(dispatch.id)
            const stops = new TerminalWorkerTurnStops({
              getDb: () => db,
              getHandle: handle,
              getProcessIncarnation: (h) => `inc:${h}`,
              readHookRow: (k) => g.detector.latestRow(k),
              awaitLimitSwitch: (k, at) => g.trigger.awaitLimitSwitch(k, at),
              classifyLimit: (row, now) => g.trigger.classifyLimit(row, now),
              readScreen: async (h) => ({
                handle: h,
                status: 'running',
                tail: [message],
                truncated: false,
                nextCursor: null
              }),
              setTimer: (fn) => (fn(), { cancel: () => {} }),
              takeOpenApproval: async () => null,
              markApprovalReported: () => {},
              isWaitingForMail: () => false,
              notify: () => {}
            })
            g.detector.subscribe((c) => stops.observe(c))
          }
          if (idx === 1) {
            await g.clearAndResume(PANE)
            await g.accept(PANE, 0)
            await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: CONTINUE_PROMPT })
          } else {
            await g.followupAndAccept(PANE, 0)
          }
          await g.stopAuth(PANE, message)
          await g.stopAuth(PANE, message)
          expect(g.host()).toBe('acc-b')
          expect(g.moves).toEqual(['1:acc-b'])
          const failed = events().filter((e) => e.properties.result === 'failed_other')
          expect(failed).toHaveLength(1)
          const { provider, surface, hop, result, reason } = failed[0]!.properties
          const props = { provider, surface, hop, result, reason }
          expect(props).toEqual({
            provider: 'claude',
            surface: 'terminal',
            hop: 0,
            result: 'failed_other',
            reason: expectedReason
          })
          expect(validate('automatic_account_switch_continued', props).ok).toBe(true)
          expect(validate('automatic_account_switch_continued', { ...props, message }).ok).toBe(
            false
          )
          expect(failed[0]!.properties.recover_ms_bucket).toBeUndefined()
          if (db) {
            const mailbox = db.runDeliveries.getUnreadRunMailbox(runId, 20, ['escalation'])
            expect(mailbox).toHaveLength(1)
            const payload = JSON.parse(mailbox[0]!.payload ?? '{}')
            expect(payload.stopReason).toBe('errored')
            expect(payload.failureKind).toBeUndefined()
            expect(mailbox[0]!.body).toContain(message)
          }
        } finally {
          db?.close()
          g.cleanup()
        }
      })
    }
    await withTelemetryCapture(false, async (events) => {
      const g = await createClaudeHookGate()
      try {
        await g.triggerQuotaOnA(PANE)
        await g.followupAndAccept(PANE, 0)
        await g.stopAuth(PANE, REFUSED_ORG)
        expect(events()).toHaveLength(0)
      } finally {
        g.cleanup()
      }
    })
  })

  it('never moves on a newer prompt before or after acceptance, even with identical words', async () => {
    for (const variant of ['person-before-ack', 'same-words-after-ack'] as const) {
      const g = await createClaudeHookGate()
      try {
        await g.triggerQuotaOnA(PANE)
        if (variant === 'person-before-ack') {
          await g.clearAndResume(PANE)
          await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'different work' })
          await g.accept(PANE, 0)
        } else {
          await g.followupAndAccept(PANE, 0)
          await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: CONTINUE_PROMPT })
        }
        await g.stopAuth(PANE, LOGIN_EXPIRED)
        expect(g.host()).toBe('acc-b')
        expect(g.moves).toEqual(['1:acc-b'])
      } finally {
        g.cleanup()
      }
    }
  })

  it.each(['other token', 'missing token', 'no tokens', 'other session'])(
    'ignores an unowned failure with %s',
    async (variant) => {
      const g = await createClaudeHookGate([PANE], {
        processless: true,
        tokenless: variant === 'no tokens',
        otherFailureSession: variant === 'other session'
      })
      try {
        await g.triggerQuotaOnA(PANE)
        await g.followupAndAccept(PANE)
        await g.stopAuth(PANE, LOGIN_EXPIRED, {
          oldProcess: variant !== 'other session',
          promptId: '',
          omitToken: variant === 'missing token'
        })
        expect(g.moves).toEqual(['1:acc-b'])
      } finally {
        g.cleanup()
      }
    }
  )

  it('does not arm a delivery superseded by working activity during the cleared gap', async () => {
    await withTelemetryCapture(true, async (events) => {
      const g = await createClaudeHookGate()
      try {
        await g.triggerQuotaOnA(PANE)
        g.clear(PANE)
        g.trigger.observe({
          ...movedToDone(),
          paneKey: PANE,
          kind: 'seeded',
          phase: 'working',
          fromTitle: true
        })
        await g.accept(PANE)
        await g.post(PANE, { hook_event_name: 'SessionStart', source: 'resume' })
        await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: CONTINUE_PROMPT })
        await g.stopAuth(PANE, REFUSED_ORG)
        expect(events().filter((e) => e.properties.result === 'failed_other')).toHaveLength(0)
      } finally {
        g.cleanup()
      }
    })
  })

  it('keeps the refused terminal and its follower on B when only the follower expires', async () => {
    await withTelemetryCapture(true, async (events) => {
      const g = await createClaudeHookGate([PANE, GOOD_PANE])
      try {
        await g.triggerQuotaOnA(PANE)
        await g.triggerQuotaOnA(GOOD_PANE)
        await g.followupAndAccept(PANE, 0)
        await g.followupAndAccept(GOOD_PANE, 0)
        await g.stopAuth(PANE, REFUSED_ORG)
        await g.stopAuth(GOOD_PANE, LOGIN_EXPIRED)
        expect(g.moves).toEqual(['1:acc-b', '2:acc-b'])
        expect(g.switches).toEqual([{ paneKey: PANE, onward: false, hop: 0 }])
        expect(events().filter((e) => e.properties.result === 'failed_other')).toHaveLength(1)
      } finally {
        g.cleanup()
      }
    })
  })

  it('keeps Codex and Antigravity onward behavior unchanged', async () => {
    for (const provider of ['codex', 'antigravity'] as const) {
      for (const stampChanged of [false, true]) {
        let host = 'acc-a'
        let pane: AccountPane = {
          agent: provider,
          paneKey: PANE_KEY,
          session: { key: 'session_id', id: 'sess-1' },
          pty: { ...makePty('pty-a'), incarnationId: 'inc-a' },
          account: 'acc-a'
        }
        const failRow = (at: number, error: string) =>
          makeRow({
            agentType: provider,
            stateStartedAt: at,
            mainAgent: {
              state: 'done',
              outcome: 'failure',
              stateStartedAt: at,
              failure: { error, message: 'text' }
            }
          })
        let row: AgentStatusIpcPayload | null = failRow(NOW - 1000, 'usage_limit_exceeded')
        const movedToB = Promise.withResolvers<void>()
        const gate = Promise.withResolvers<boolean>()
        const moves: string[] = []
        const adapter = makeOnwardTestAdapter({
          provider,
          panes: () => [pane],
          paneForKey: () => pane,
          host: () => host,
          limit: (r) =>
            r.mainAgent?.failure?.error === 'usage_limit_exceeded'
              ? { resetsAt: NOW + 60_000 }
              : null,
          onSwitch: (cut) => ({
            ...cut,
            movedTo: (host = host === 'acc-a' ? 'acc-b' : 'acc-c')
          })
        })
        const mover = makeMoverTestDouble(async (_p, _t, _pane, opts) => {
          const target = opts?.target ?? ''
          moves.push(target)
          pane = {
            ...pane,
            pty: { ...makePty(`pty-${target}`), incarnationId: `inc-${target}` },
            account: target
          }
          if (target === 'acc-b') {
            movedToB.resolve()
          }
          return {
            moved: true as const,
            ptyId: pane.pty.ptyId,
            followupAccepted: target === 'acc-b' ? gate.promise : Promise.resolve(true)
          }
        })
        const trigger = new TerminalUsageLimit({
          isSwitchingEnabled: () => true,
          adapters: () => new Map([[provider, adapter]]),
          paneMover: () => mover,
          hostLaunchHome: async () => ({ variable: 'HOME', path: '/tmp/a' }),
          readHookRow: () => row,
          phaseOf: () => 'done',
          readCooldowns: () => undefined,
          now: () => NOW
        })
        trigger.observe(movedToDone())
        expect((await withTimeoutResult(movedToB.promise, 2000)).ok).toBe(true)
        row = stampChanged ? makeRow({ agentType: provider, stateStartedAt: NOW - 500 }) : null
        gate.resolve(true)
        await trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)
        row = failRow(NOW, provider === 'codex' ? 'unauthorized' : 'authentication_failed')
        trigger.observe(movedToDone({ at: NOW + 10 }))
        await trigger.awaitLimitSwitch(PANE_KEY, NOW)
        expect(moves).toEqual(stampChanged ? ['acc-b'] : ['acc-b', 'acc-c'])
      }
    }
  })
})
