import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/rows/status-ipc-payload'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { resolveOnwardHostAccount } from '../../../providers/accounts/automatic-switch-onward'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { expect, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { readHostAgentProcess } from '../../../agent-hooks/server/exits/windows-hook-agent-process'
import {
  buildBody,
  ingestProgramStatusOsc,
  PANE,
  postHookEvent
} from '../../../agent-hooks/server/testing/server.test-fixtures'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { makePty, makeRow, movedToDone, NOW, PANE_KEY } from './terminal-usage-limit.test-fixture'
import { detectClaudeTerminalUsageLimit } from './terminal-usage-limit-detect'
import { TerminalUsageLimit } from './terminal-usage-limit'

export type AccountPane = AutomaticSwitchTerminalPane & { account: string }

type HookOptions = { oldProcess?: boolean; promptId?: string; omitToken?: boolean }

function makeMoverTestDouble(movePane: AutomaticPaneMover['movePane']): AutomaticPaneMover {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AutomaticPaneMover double for unit tests
  return { movePane } as unknown as AutomaticPaneMover
}

export function makeOnwardTestAdapter(args: {
  provider: 'claude' | 'codex' | 'antigravity'
  panes: () => AccountPane[]
  paneForKey: (k: string) => AccountPane | null
  host: () => string
  onSwitch: (cut: AutomaticAccountSwitchCut) => AutomaticAccountSwitchResult
  limit: NonNullable<NonNullable<AutomaticSwitchAdapter['terminal']>['limit']>
}): AutomaticSwitchAdapter {
  const handled: string[] = []
  return {
    provider: args.provider,
    label: args.provider,
    after: () => 0,
    idle: () => true,
    stateKey: () => 'k',
    onwardAccount: (root, _r, id) =>
      resolveOnwardHostAccount(
        { automaticAccountSwitchHandledCuts: { [args.provider]: handled } },
        args.provider,
        args.host(),
        root,
        id,
        3
      ),
    terminal: {
      agents: [args.provider],
      resumes: true,
      panes: async () => args.panes(),
      paneForKey: args.paneForKey,
      paneAccount: (p) => args.paneForKey(p.paneKey)?.account ?? null,
      hostAccount: args.host,
      warm: async () => true,
      limit: args.limit
    },
    switch: async ({ cuts: [cut] }) => {
      const result = args.onSwitch(cut)
      if (!('reasons' in result)) {
        handled.push(automaticSwitchCutIdentity(cut.id, cut.cut))
      }
      return result
    }
  }
}

export async function createClaudeHookGate(
  paneKeys: readonly string[] = [PANE],
  options: { processless?: boolean; tokenless?: boolean; otherFailureSession?: boolean } = {}
) {
  let clock = NOW
  const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock)
  const dir = mkdtempSync(join(tmpdir(), 'orca-claude-gate-'))
  const server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(dir, 'orca') })
  const oldGone = new Set<string>()
  const liveProc = (await readHostAgentProcess(process.pid)) ?? {
    pid: process.pid,
    platform: process.platform,
    startTime: 'birth'
  }
  const oldProc = { pid: 5150, platform: process.platform, startTime: 'old-birth' }
  server.setHookRootEvidenceReader(async ({ paneKey, process: proc }) => ({
    verdict: oldGone.has(paneKey) && proc.pid === oldProc.pid ? 'competing' : 'root',
    binding: String(proc.pid)
  }))
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => 'wt-1',
    subscribeToPtyExit: () => () => {},
    now: () => clock
  })
  detector.attach(server)
  const sidOf = (k: string) =>
    k === PANE ? 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' : 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const panes = new Map<string, AccountPane>()
  const gates = new Map<string, PromiseWithResolvers<boolean>[]>()
  const deliveries = new Map<string, Promise<unknown>[]>()
  const moves: string[] = []
  const refusedBefore: (string | null)[][] = []
  const switches: { paneKey: string; onward: boolean; hop: number }[] = []
  let host = 'acc-a'
  const makePane = (k: string, account: string): AccountPane => ({
    agent: 'claude',
    paneKey: k,
    session: {
      key: 'session_id',
      id: sidOf(k)
    },
    pty: {
      ...makePty(`${k}:${account}`),
      incarnationId: `inc:${account}`,
      launchToken: account === 'acc-a' ? `old-${k}` : `new-${k}`
    },
    account
  })
  for (const k of paneKeys) {
    panes.set(k, makePane(k, 'acc-a'))
    gates.set(k, [Promise.withResolvers<boolean>(), Promise.withResolvers<boolean>()])
  }
  const adapter = makeOnwardTestAdapter({
    provider: 'claude',
    panes: () => [...panes.values()],
    paneForKey: (k) => panes.get(k) ?? null,
    host: () => host,
    limit: detectClaudeTerminalUsageLimit,
    onSwitch: (cut) => {
      const hop = cut.onward ? 1 : 0
      refusedBefore.push(cut.cut.refused?.map((refusal) => refusal.id) ?? [])
      switches.push({ paneKey: cut.subject?.paneKey ?? '', onward: Boolean(cut.onward), hop })
      host = host === 'acc-a' ? 'acc-b' : 'acc-c'
      return { ...cut, movedTo: host, ...(hop > 0 ? { hop } : {}) }
    }
  })
  const mover = makeMoverTestDouble(async (_p, _t, pane, opts) => {
    const target = opts?.target ?? ''
    const previous = deliveries.get(pane.paneKey) ?? []
    const outcome = trigger.awaitLimitSwitch(
      pane.paneKey,
      detector.latestRow(pane.paneKey)!.stateStartedAt
    )!
    deliveries.set(pane.paneKey, [...previous, outcome])
    moves.push(`${pane.paneKey === PANE ? '1' : '2'}:${target}`)
    panes.set(pane.paneKey, makePane(pane.paneKey, target))
    opts?.beforeFollowup?.(`${pane.paneKey}:${target}`)
    return {
      moved: true as const,
      ptyId: `${pane.paneKey}:${target}`,
      followupAccepted:
        gates.get(pane.paneKey)?.[previous.length]?.promise ?? Promise.resolve(false)
    }
  })
  const inputs: ((ptyId: string, at: number, data: string) => void)[] = []
  // Changing the incoming hook's session also resets the turn before recovery sees it.
  const recoveryRow = (row: ReturnType<typeof detector.latestRow>) =>
    options.otherFailureSession && row?.mainAgent?.failure?.error === 'authentication_failed'
      ? { ...row, providerSession: { key: 'session_id' as const, id: sidOf('other') } }
      : row
  const trigger = new TerminalUsageLimit({
    runFacts: { onInput: (listener) => (inputs.push(listener), () => {}) },
    isSwitchingEnabled: () => true,
    adapters: () => new Map([['claude', adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: (k) => recoveryRow(detector.latestRow(k)),
    phaseOf: (k) => detector.phaseOf(k),
    readCooldowns: () => undefined,
    now: () => clock
  })
  detector.subscribe((c, row) => trigger.observe(c, row && recoveryRow(row)))
  server.subscribeEnrichedStatus((event) => {
    if (trigger.hasPendingClaude) {
      trigger.observeClaudeStop(event.hookEventName, recoveryRow(toAgentStatusIpcPayload(event))!)
    }
  })
  const promptSeq = new Map<string, number>()
  const post = async (k: string, payload: Record<string, unknown>, opts?: HookOptions) => {
    clock += 20
    const isOld = opts?.oldProcess ?? !oldGone.has(k)
    const n = (promptSeq.get(k) ?? 0) + (payload.hook_event_name === 'UserPromptSubmit' ? 1 : 0)
    promptSeq.set(k, n)
    const pid =
      opts?.promptId ??
      (payload.hook_event_name === 'SessionStart'
        ? undefined
        : `11111111-1111-4111-8111-11111111111${Math.min(n, 9)}`)
    const agentProcess = JSON.stringify(isOld ? oldProc : liveProc)
    const res = await postHookEvent(
      server,
      buildBody(
        { session_id: panes.get(k)!.session!.id, ...(pid ? { prompt_id: pid } : {}), ...payload },
        {
          paneKey: k,
          tabId: k === PANE ? 'tab-1' : 'tab-good',
          agentProcess: options.processless ? undefined : agentProcess,
          launchToken:
            options.tokenless || opts?.omitToken ? undefined : `${isOld ? 'old' : 'new'}-${k}`
        }
      )
    )
    expect(res.status).toBe(204)
  }
  const clear = (k: string) => {
    clock += 20
    server.clearPaneState(k, { forgetAgentExit: true })
    oldGone.add(k)
  }
  const launchReplacement = (k: string, retired = false) => {
    const stopped = detector.latestRow(k)!
    clear(k)
    if (retired) {
      server.retirePaneAuthority(k)
    }
    server.setTerminalPaneLifecycle({
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true,
      readSavedRecord: () => ({
        paneKey: k,
        worktreeId: 'wt-1',
        agent: 'claude',
        providerSession: stopped.providerSession!,
        state: 'done',
        mainAgent: stopped.mainAgent,
        prompt: '',
        capturedAt: clock,
        updatedAt: stopped.receivedAt,
        origin: 'live'
      })
    })
    server.recordLaunchResumeIdentity({
      paneKey: k,
      worktreeId: 'wt-1',
      agentType: 'claude',
      providerSession: stopped.providerSession!,
      launchedAt: clock
    })
    expect(detector.latestRow(k)?.observation?.origin).toBe('launch')
  }
  const reportWorking = () => {
    clock += 20
    ingestProgramStatusOsc(server, '\x1b]7501;state=working:app=claude-code\x1b\\')
  }
  const clearAndResume = async (k: string) => {
    clear(k)
    await post(k, { hook_event_name: 'SessionStart', source: 'resume' })
  }
  const accept = async (k: string, index = 0) => {
    clock += 20
    gates.get(k)![index]!.resolve(true)
    expect((await withTimeoutResult(deliveries.get(k)![index]!, 2000)).ok).toBe(true)
  }
  const triggerQuotaOnA = async (k: string) => {
    await post(k, { hook_event_name: 'SessionStart', source: 'startup' })
    await post(k, { hook_event_name: 'UserPromptSubmit', prompt: 'work' })
    await post(k, {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      last_assistant_message: "You've hit your limit · resets 8pm (UTC)"
    })
  }
  const followupAndAccept = async (k: string, index = 0) => {
    await clearAndResume(k)
    await post(k, { hook_event_name: 'UserPromptSubmit', prompt: CONTINUE_PROMPT })
    await accept(k, index)
  }
  const stopAuth = (k: string, message: string, opts?: HookOptions) =>
    post(
      k,
      {
        hook_event_name: 'StopFailure',
        error: 'authentication_failed',
        last_assistant_message: message
      },
      opts
    )
  const cleanup = () => {
    server.stop()
    dateNowSpy.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
  return {
    refusedBefore,
    type: (k: string) => inputs.forEach((send) => send(panes.get(k)!.pty.ptyId, clock, 'x')),
    server,
    detector,
    trigger,
    panes,
    moves,
    switches,
    host: () => host,
    post,
    clearAndResume,
    launchReplacement,
    reportWorking,
    accept,
    triggerQuotaOnA,
    clear,
    followupAndAccept,
    stopAuth,
    cleanup
  }
}

export async function startOnwardMove(provider: 'codex' | 'antigravity', stampChanged = false) {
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
  let row: ReturnType<typeof makeRow> | null = failRow(NOW - 1000, 'usage_limit_exceeded')
  const movedToB = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<boolean>()
  const moves: string[] = []
  const adapter = makeOnwardTestAdapter({
    provider,
    panes: () => [pane],
    paneForKey: () => pane,
    host: () => host,
    limit: (r) =>
      r.mainAgent?.failure?.error === 'usage_limit_exceeded' ? { resetsAt: NOW + 60_000 } : null,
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
    opts?.beforeFollowup?.(pane.pty.ptyId)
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
    phaseOf: () => (row?.state === 'working' ? 'working' : 'done'),
    readCooldowns: () => undefined,
    now: () => NOW
  })
  trigger.observe(movedToDone())
  expect((await withTimeoutResult(movedToB.promise, 2000)).ok).toBe(true)
  row = stampChanged
    ? makeRow({
        agentType: provider,
        stateStartedAt: NOW - 500,
        mainAgent: { state: 'done', stateStartedAt: NOW - 500 }
      })
    : null
  if (stampChanged) {
    trigger.observe(movedToDone())
  }
  gate.resolve(true)
  await trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)
  return {
    trigger,
    moves,
    adapter,
    fail(error: string) {
      row = failRow(NOW, error)
      return row
    }
  }
}

export const LOST_MOVE_CASES: readonly [
  number,
  {
    ok?: true
    off?: true
    picked?: string
    isWorkspaceAsleep?: (id: string) => boolean
    replacementRow?: () => AgentStatusIpcPayload | null
    dispatchId?: string
  }
][] = [
  [1, {}],
  [1, { replacementRow: () => makeRow({ sessionBoundary: true }) }],
  [0, { ok: true }],
  [0, { off: true }],
  [0, { picked: 'acc-c' }],
  [0, { isWorkspaceAsleep: (id) => id === 'wt-1' }],
  [0, { replacementRow: () => makeRow({ state: 'working', stateStartedAt: NOW + 10 }) }],
  [
    0,
    {
      replacementRow: () =>
        makeRow({
          stateStartedAt: NOW + 10,
          mainAgent: { state: 'done', outcome: 'success', stateStartedAt: NOW + 10 }
        })
    }
  ],
  [0, { dispatchId: 'disp-1' }]
]

export async function runAgyMissingSuccessorMove(continued: boolean): Promise<number> {
  let host = 'acc-a'
  const told: AgentStatusIpcPayload[] = []
  let pane: AccountPane = {
    agent: 'antigravity',
    paneKey: PANE_KEY,
    session: { key: 'conversation_id', id: 'conv-1' },
    pty: { ...makePty(), incarnationId: 'inc-a' },
    account: 'acc-a'
  }
  const row = makeRow({
    agentType: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'conv-1' }
  })
  const adapter = makeOnwardTestAdapter({
    provider: 'antigravity',
    panes: () => [pane],
    paneForKey: (k) => (k === PANE_KEY ? pane : null),
    host: () => host,
    limit: () => ({ resetsAt: NOW + 60_000 }),
    onSwitch: (cut) => ({ ...cut, movedTo: (host = 'acc-b') })
  })
  const mover = makeMoverTestDouble(async () => {
    pane = {
      ...pane,
      session: null,
      pty: { ...makePty('pty-b'), incarnationId: 'inc-b' },
      account: 'acc-b'
    }
    return { moved: true as const, ptyId: 'pty-b', followupAccepted: Promise.resolve(continued) }
  })
  const t = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([['antigravity', adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'HOME', path: '/tmp/a' }),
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
