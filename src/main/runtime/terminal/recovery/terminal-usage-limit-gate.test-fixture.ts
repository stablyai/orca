import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { readHostAgentProcess } from '../../../agent-hooks/server/exits/windows-hook-agent-process'
import {
  buildBody,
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
import { makePty, NOW } from './terminal-usage-limit.test-fixture'
import { detectClaudeTerminalUsageLimit } from './terminal-usage-limit-detect'
import { TerminalUsageLimit } from './terminal-usage-limit'

export type AccountPane = AutomaticSwitchTerminalPane & { account: string }

export const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

export function makeMoverTestDouble(movePane: AutomaticPaneMover['movePane']): AutomaticPaneMover {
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
  return {
    provider: args.provider,
    label: args.provider,
    after: () => 0,
    idle: () => true,
    stateKey: () => 'k',
    onwardAccount: (_c, _r, id) => (id === args.host() ? id : undefined),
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
    switch: async ({ cuts: [cut] }) => args.onSwitch(cut)
  }
}

export async function createClaudeHookGate(paneKeys: readonly string[] = [PANE]) {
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
  const moves: string[] = []
  const switches: { paneKey: string; onward: boolean; hop: number }[] = []
  let host = 'acc-a'
  const makePane = (k: string, account: string): AccountPane => ({
    agent: 'claude',
    paneKey: k,
    session: { key: 'session_id', id: sidOf(k) },
    pty: { ...makePty(`${k}:${account}`), incarnationId: `inc:${account}` },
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
      switches.push({ paneKey: cut.subject?.paneKey ?? '', onward: Boolean(cut.onward), hop })
      host = host === 'acc-a' ? 'acc-b' : 'acc-c'
      return { ...cut, movedTo: host, ...(hop > 0 ? { hop } : {}) }
    }
  })
  const moveCounts = new Map<string, number>()
  const mover = makeMoverTestDouble(async (_p, _t, pane, opts) => {
    const target = opts?.target ?? ''
    const idx = moveCounts.get(pane.paneKey) ?? 0
    moveCounts.set(pane.paneKey, idx + 1)
    moves.push(`${pane.paneKey === PANE ? '1' : '2'}:${target}`)
    panes.set(pane.paneKey, makePane(pane.paneKey, target))
    return {
      moved: true as const,
      ptyId: `${pane.paneKey}:${target}`,
      followupAccepted: gates.get(pane.paneKey)?.[idx]?.promise ?? Promise.resolve(false)
    }
  })
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([['claude', adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: (k) => detector.latestRow(k),
    phaseOf: (k) => detector.phaseOf(k),
    readCooldowns: () => undefined,
    now: () => clock
  })
  detector.subscribe((c) => trigger.observe(c))
  const promptSeq = new Map<string, number>()
  const post = async (
    k: string,
    payload: Record<string, unknown>,
    opts?: { oldProcess?: boolean; promptId?: string }
  ) => {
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
        { session_id: sidOf(k), ...(pid ? { prompt_id: pid } : {}), ...payload },
        {
          paneKey: k,
          tabId: k === PANE ? 'tab-1' : 'tab-good',
          agentProcess,
          launchToken: `${isOld ? 'old' : 'new'}-${k}`
        }
      )
    )
    expect(res.status).toBe(204)
    await flushMicrotasks()
  }
  const clearAndResume = async (k: string) => {
    clock += 20
    server.clearPaneState(k, { forgetAgentExit: true })
    oldGone.add(k)
    await flushMicrotasks()
    await post(k, { hook_event_name: 'SessionStart', source: 'resume' })
  }
  const accept = async (k: string, index = 0) => {
    clock += 20
    gates.get(k)![index]!.resolve(true)
    await flushMicrotasks()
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
  const stopAuth = (
    k: string,
    message: string,
    opts?: { oldProcess?: boolean; promptId?: string }
  ) =>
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
    detector,
    trigger,
    panes,
    moves,
    switches,
    host: () => host,
    post,
    clearAndResume,
    accept,
    triggerQuotaOnA,
    followupAndAccept,
    stopAuth,
    cleanup
  }
}
