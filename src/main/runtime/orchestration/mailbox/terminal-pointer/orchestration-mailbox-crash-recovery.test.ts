import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import { hasAutomaticInstallBlockingWork } from '../../../../updater/lifecycle/automatic-install-blocking-work'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createRuntime,
  driveToLiveIdle,
  insertDirectRunMessage,
  LAUNCH_TOKEN,
  PANE_KEY,
  pointerCount,
  registerSecondPane,
  SECOND_LEAF_ID,
  SECOND_PANE_KEY,
  SECOND_PTY_ID,
  SECOND_TAB_ID,
  SECOND_TERMINAL_HANDLE,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentProcessIdentity } from '#shared/agent-status/process/agent-process-presence'
import { probeAgentProcessPresence } from '#shared/agent-status/process/agent-process-presence-probe'
import { resolvePtyForegroundMembers } from '../../../../pty/process-retirement/pty-master-foreground-observation'
import { registerBoundPty } from '../../../terminal/layout/bind-first-pane.test-fixture'
import { checkBoundMailbox } from './orchestration-mailbox-check.test-fixture'

import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { MAILBOX_POINTER_ENTER_ATTEMPTED } from '../../db/messages/mailbox-pointer-enter-state'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const processTable = vi.hoisted((): { rows: ProcessTableRow[]; onRead?: () => unknown } => ({
  rows: []
}))
vi.mock('../../../../pty/process-retirement/terminal-process-rows', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readTerminalProcessRows: async (rootPid: number) => {
    await processTable.onRead?.()
    const root = processTable.rows.find((row) => row.pid === rootPid)
    return root ? processTable.rows.filter((row) => row.tty === root.tty) : null
  }
}))

describe('orchestration mailbox crash recovery', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('holds an automatic restart until a dispatch settles', async () => {
    const db = new OrchestrationDb(':memory:')
    const { runtime } = await createRuntime(db)
    await registerSecondPane(runtime)
    await runtime.listTerminals()
    const run = createBoundRun(db, 'Update during a dispatch')
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent').mockImplementationOnce(async () => {
      expect(hasAutomaticInstallBlockingWork()).toBe(true)
      return false
    })
    const response = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'req-dispatch-during-update',
      authToken: 'test-auth-token',
      method: 'orchestration.dispatch',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: {
        terminalHandle: TERMINAL_HANDLE,
        paneKey: PANE_KEY,
        launchToken: LAUNCH_TOKEN
      },
      params: { task: task.id, to: SECOND_TERMINAL_HANDLE, from: TERMINAL_HANDLE, inject: true }
    })
    expect(response).toMatchObject({ ok: false, error: { code: 'inject_rejected' } })
    expect(hasAutomaticInstallBlockingWork()).toBe(false)
    db.close()
  })

  it('offers a waiting worker completion when run-use returns to an already idle terminal', async () => {
    vi.useFakeTimers()
    const db = new OrchestrationDb(':memory:')
    const { runtime, write } = await createRuntime(db, { foregroundProcess: 'codex' })
    const run = createBoundRun(db, 'First Run')
    createBoundRun(db, 'Other Run', { rebind: true })
    await driveToLiveIdle(runtime)
    await vi.advanceTimersByTimeAsync(1_000)
    const report = db.messages.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: `run:${run.id}`,
      type: 'worker_done',
      subject: 'Finished while unbound',
      deliveryContract: 'current_delivery'
    })
    runtime.notifyMessageArrived(report.to_handle, report.type)
    await vi.advanceTimersByTimeAsync(90 * 60_000)
    expect(pointerCount(write)).toBe(0)
    expect(db.inbox.getMessageById(report.id)?.delivered_at).toBeNull()

    const response = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'req-resume-run',
      authToken: 'test',
      method: 'orchestration.runUse',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: {
        terminalHandle: TERMINAL_HANDLE,
        paneKey: PANE_KEY,
        launchToken: LAUNCH_TOKEN
      },
      params: { id: run.id, from: TERMINAL_HANDLE }
    })
    expect(response.ok).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.inbox.getMessageById(report.id)?.delivered_at).toBeTruthy()
    expect((await checkBoundMailbox(runtime)).messages).toMatchObject([{ id: report.id }])
    db.close()
  })

  it('does not replay Enter when Enter was accepted before settlement', async () => {
    vi.useFakeTimers()
    const directory = mkdtempSync(join(tmpdir(), 'orca-mailbox-enter-crash-'))
    temporaryDirectories.push(directory)
    const dbPath = join(directory, 'orchestration.db')
    const firstDb = new OrchestrationDb(dbPath)
    const first = await createRuntime(firstDb)
    const run = createBoundRun(firstDb, 'Enter crash Run')
    const message = insertDirectRunMessage(firstDb, run.id, 'Visible before Enter crash')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's write mock takes (ptyId, payload).
    const recordWrite = first.write as unknown as (id: string, payload: string) => unknown
    const write = vi.fn((ptyId: string, data: string) => {
      recordWrite(ptyId, data)
      if (data === '\r') {
        firstDb.close()
      }
      return true
    })
    first.runtime.setPtyController({
      write,
      writeWithSettlement: settledWriteStub(write),
      kill: vi.fn(),
      getForegroundProcess: async () => null
    })

    await driveToLiveIdle(first.runtime)
    await vi.advanceTimersByTimeAsync(500)
    expect(pointerCount(first.write)).toBe(1)
    expect(first.write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)

    const restartedDb = new OrchestrationDb(dbPath)
    expect(restartedDb.inbox.getMessageById(message.id)).toMatchObject({
      read: 0,
      delivered_at: null,
      pointer_enter_pending: MAILBOX_POINTER_ENTER_ATTEMPTED
    })
    const restarted = await createRuntime(restartedDb)
    await driveToLiveIdle(restarted.runtime)
    await vi.advanceTimersByTimeAsync(500)
    const checked = await checkBoundMailbox(restarted.runtime)

    expect(pointerCount(restarted.write)).toBe(0)
    expect(restarted.write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(0)
    expect(checked.messages).toEqual([expect.objectContaining({ id: message.id })])
    restartedDb.close()
  })

  it('refuses to inject a brief into the bare shell an exited Codex left its screen in', async () => {
    const db = new OrchestrationDb(':memory:')
    const { runtime, write } = await createRuntime(db, {
      headless: true,
      foregroundProcess: 'bash',
      foregroundObservation: { foregroundKind: 'shell', processName: 'bash' }
    })
    registerBoundPty(runtime, SECOND_PTY_ID, WORKTREE_ID, null, {
      tabId: SECOND_TAB_ID,
      leafId: SECOND_LEAF_ID,
      incarnationId: 'second-pane-incarnation'
    })
    runtime.registerPreAllocatedHandleForPty(SECOND_PTY_ID, SECOND_TERMINAL_HANDLE)
    const capture = join(__dirname, '../../../__fixtures__/codex-0-150-1-turn.txt')
    const screen = readFileSync(capture, 'utf8')
    runtime.parts.ingestion.onPtyData(SECOND_PTY_ID, `${screen}\r\nbash-prompt$ `, 1)
    const run = createBoundRun(db, 'dispatch to a pane whose agent quit')
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    const response = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'req-dispatch-bare-shell',
      authToken: 'test-auth-token',
      method: 'orchestration.dispatch',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: {
        terminalHandle: TERMINAL_HANDLE,
        paneKey: PANE_KEY,
        launchToken: LAUNCH_TOKEN
      },
      params: { task: task.id, to: SECOND_TERMINAL_HANDLE, from: TERMINAL_HANDLE, inject: true }
    })
    expect(response).toMatchObject({ ok: false, error: { code: 'inject_rejected' } })
    expect(write).not.toHaveBeenCalled()
    db.close()
  })
})

const SHELL_PID = 100
const CLAUDE_PID = 200
const OTHER_PID = 300
const CLAUDE_STARTED = 'Sat Jan 2 10:00:00 2027'
const LATER = 'Sat Jan 2 11:00:00 2027'

type Process = Partial<ProcessTableRow> & { pid: number; command: string }

/** Each process leads its own job unless it says otherwise; `front` holds the terminal. */
function paneProcesses(front: number, processes: readonly Process[]): ProcessTableRow[] {
  return [{ pid: SHELL_PID, ppid: 1, command: '-zsh' }, ...processes].map((row: Process) => ({
    ppid: SHELL_PID,
    stat: 'S',
    startTime: 'Sat Jan 2 09:00:00 2027',
    pgid: row.pid,
    tpgid: front,
    tty: 'ttys001',
    ...row
  }))
}

const claude = (command: string): Process => ({
  pid: CLAUDE_PID,
  startTime: CLAUDE_STARTED,
  command
})

/** A Claude whose hooks named its process, in the second pane; names and jobs come from `processTable`. */
async function hookedClaudePane() {
  const db = new OrchestrationDb(':memory:')
  const front = () => {
    const group = processTable.rows[0].tpgid!
    const sample = resolvePtyForegroundMembers(processTable.rows, group)
    return {
      foregroundKind:
        sample.verdict === 'observed' ? sample.foregroundKind : ('non-shell' as const),
      // The program's own name stays known when its command line cannot be read.
      processName: (sample.verdict === 'observed' && sample.processName) || '2.1.358'
    }
  }
  let incarnationId = 'claude-incarnation'
  const hook: { reported: boolean; agentType: TuiAgent; process: AgentProcessIdentity } = {
    reported: true,
    agentType: 'claude',
    process: {
      pid: CLAUDE_PID,
      platform: process.platform === 'linux' ? 'linux' : 'darwin',
      startTime: CLAUDE_STARTED
    }
  }
  const hooked = (paneKey: string) => hook.reported && paneKey.startsWith(`${SECOND_TAB_ID}:`)
  const { runtime, write } = await createRuntime(db, {
    rootProcessId: SHELL_PID,
    foregroundProcess: async () => front().processName,
    confirmForegroundProcess: async () => front().processName,
    foregroundObservation: {
      get foregroundKind() {
        return front().foregroundKind
      },
      get processName() {
        return front().processName
      }
    },
    checkHookAgentPresence: async (paneKey) =>
      hooked(paneKey)
        ? probeAgentProcessPresence(
            hook.process,
            async (pid) => {
              const row = processTable.rows.find((candidate) => candidate.pid === pid)
              return row
                ? {
                    verdict: 'live',
                    startTime: row.startTime!,
                    zombie: false,
                    stopped: row.stat === 'T'
                  }
                : { verdict: 'exited' }
            },
            hook.process.platform
          )
        : null,
    agentHookDeps: {
      readObservedAgentStatusPaneIdentity: (paneKey) =>
        hooked(paneKey)
          ? {
              kind: 'observed',
              terminalHandle: SECOND_TERMINAL_HANDLE,
              processIncarnation: `${SECOND_PTY_ID}:${incarnationId}`,
              dispatchId: null
            }
          : { kind: 'unobserved' },
      getPaneAgentIdentity: (paneKey) =>
        hooked(paneKey)
          ? {
              ended: false,
              sessionOwner: { ...hook.process },
              status: {
                paneKey,
                connectionId: null,
                agentType: hook.agentType,
                state: 'done',
                prompt: '',
                receivedAt: 1,
                stateStartedAt: 1
              }
            }
          : null
    }
  })
  const bind = (next: string) => {
    incarnationId = next
    registerBoundPty(runtime, SECOND_PTY_ID, WORKTREE_ID, null, {
      tabId: SECOND_TAB_ID,
      leafId: SECOND_LEAF_ID,
      incarnationId
    })
  }
  bind(incarnationId)
  runtime.registerPreAllocatedHandleForPty(SECOND_PTY_ID, SECOND_TERMINAL_HANDLE)
  const run = createBoundRun(db, 'two tasks for one agent')
  let sequence = 0
  const print = async (data: string) => {
    runtime.parts.ingestion.onPtyData(SECOND_PTY_ID, data, ++sequence)
    await runtime.parts.screens.serializeMainTerminalBuffer(SECOND_PTY_ID)
  }
  const call = (method: string, params: Record<string, unknown>) =>
    new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: `req-${++sequence}`,
      authToken: 'test-auth-token',
      method,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: {
        terminalHandle: TERMINAL_HANDLE,
        paneKey: PANE_KEY,
        launchToken: LAUNCH_TOKEN
      },
      params: { from: TERMINAL_HANDLE, ...params }
    })
  const start = (spec: string) =>
    call('orchestration.workerStart', { spec, terminal: SECOND_TERMINAL_HANDLE, timeoutMs: 50 })
  const briefs = (text: string) =>
    write.mock.calls.filter(([, data]) => String(data).includes(text)).length
  const finish = (dispatchId: string) => {
    const taskId = db.dispatches.getDispatchContextById(dispatchId)!.task_id
    db.workerReports.settleWorkerReport({ taskId, dispatchId, outcome: 'succeeded', result: '{}' })
  }
  return { db, runtime, write, run, print, call, start, briefs, finish, hook, bind }
}

type HookedPane = Awaited<ReturnType<typeof hookedClaudePane>>

// Windows hosts cannot prove who holds a terminal, so hooks name no process in front there.
describe.skipIf(process.platform === 'win32')('a Claude whose command line hides its name', () => {
  afterEach(() => {
    processTable.onRead = undefined
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('takes a second task after renaming its title, and only one of two sent at once', async () => {
    const pane = await hookedClaudePane()
    processTable.rows = paneProcesses(CLAUDE_PID, [claude('company-ai --verbose')])
    await pane.print('\x1b]0;\u2733 Claude Code\x07')
    const first = await pane.start('Fix the login page')
    assert(first.ok)
    expect(pane.briefs('Fix the login page')).toBe(1)
    pane.finish(dispatchIdOf(first.result))

    await pane.print('\x1b]0;Login page\x07')
    const both = await Promise.all([
      pane.start('Fix the logout page'),
      pane.start('Fix the logout page')
    ])
    expect(both.filter((response) => response.ok)).toHaveLength(1)
    expect(both.find((response) => !response.ok)).toMatchObject({
      error: { code: 'terminal_busy' }
    })
    expect(pane.briefs('Fix the logout page')).toBe(1)
    pane.db.close()
  })

  it('gets a follow-up in its live session instead of being closed', async () => {
    const pane = await hookedClaudePane()
    processTable.rows = paneProcesses(CLAUDE_PID, [claude('company-ai --verbose')])
    await pane.print('\x1b]0;Login page\x07')
    const close = vi.spyOn(pane.runtime.parts.tabClose, 'closeTerminal')
    const { dispatch } = pane.db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'Fix the login page',
      taskRunId: pane.run.id,
      creator: { kind: 'system' },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: pane.runtime.getRuntimeId()
    })
    pane.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: SECOND_TERMINAL_HANDLE,
      paneKey: SECOND_PANE_KEY,
      processIncarnation: `${SECOND_PTY_ID}:claude-incarnation`,
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: WORKTREE_ID,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    pane.db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    pane.finish(dispatch.id)
    const sent = await pane.call('orchestration.send', {
      to: `dispatch:${dispatch.id}`,
      subject: 'One more',
      body: 'Fix the logout page too'
    })
    expect(sent).toMatchObject({ ok: true, result: { delivery: 'follow_up' } })
    expect(pane.write.mock.calls.map(([ptyId]) => ptyId)).toEqual([SECOND_PTY_ID, SECOND_PTY_ID])
    expect(pane.briefs('Fix the logout page too')).toBe(1)
    expect(close).not.toHaveBeenCalled()
    pane.db.close()
  })

  const running = claude('company-ai --verbose')
  const stopped = { ...running, stat: 'T' }
  const vim = { pid: OTHER_PID, command: 'vim notes.md' }
  it.each([
    ['an idle shell its Claude exited to', SHELL_PID, []],
    [
      'an unknown program after its Claude exited',
      OTHER_PID,
      [{ pid: OTHER_PID, command: 'psql' }]
    ],
    [
      'an unknown program named like a version',
      OTHER_PID,
      [{ pid: OTHER_PID, command: '/opt/tool/versions/2.1.358' }]
    ],
    ['vim after its Claude exited', OTHER_PID, [vim]],
    ['a shell over a Claude stopped with Ctrl-Z', SHELL_PID, [stopped]],
    ['vim over a stopped Claude', OTHER_PID, [stopped, vim]],
    ['vim over a Claude left in the background', OTHER_PID, [running, vim]],
    [
      'an editor whose own terminal runs the Claude behind a file',
      OTHER_PID,
      [
        { pid: OTHER_PID, command: 'nvim notes.md' },
        { ...running, ppid: OTHER_PID, tpgid: CLAUDE_PID, tty: 'ttys002' }
      ]
    ],
    ['a one-shot Claude', CLAUDE_PID, [claude("company-ai don't stop -- -p")]],
    ['a Claude with an unreadable command line', CLAUDE_PID, [claude('(company-ai)')]],
    ['a Claude with an empty command line', CLAUDE_PID, [claude('')]],
    [
      'a pager beside a Claude',
      CLAUDE_PID,
      [running, { pid: OTHER_PID, pgid: CLAUDE_PID, command: 'less' }]
    ],
    [
      'an editor that runs the Claude in its own job',
      OTHER_PID,
      [
        { pid: OTHER_PID, command: 'nvim notes.md' },
        { ...running, ppid: OTHER_PID, pgid: OTHER_PID }
      ]
    ],
    [
      "another program that reuses its Claude's process number",
      CLAUDE_PID,
      [{ ...running, startTime: LATER }]
    ]
  ])('types no task into %s', async (_case, front, processes) => {
    const pane = await hookedClaudePane()
    processTable.rows = paneProcesses(front, processes)
    await pane.print('\x1b]0;Login page\x07')
    expect(await pane.start('Fix the logout page')).toMatchObject({
      ok: false,
      error: { code: 'agent_unconfigured' }
    })
    expect(pane.write).not.toHaveBeenCalled()
    pane.db.close()
  })

  it.each<[string, (pane: HookedPane) => void]>([
    ['the terminal was replaced', ({ bind }) => bind('next-incarnation')],
    ['another Claude took its number', ({ hook }) => (hook.process.startTime = LATER)],
    ['another agent took its place', ({ hook }) => (hook.agentType = 'codex')],
    ['its hook record is gone', ({ hook }) => (hook.reported = false)],
    [
      'it dies and vim gets its number',
      () => {
        const vim = { pid: CLAUDE_PID, startTime: LATER, command: 'vim notes.md' }
        processTable.rows = paneProcesses(CLAUDE_PID, [vim])
      }
    ]
  ])('types no task when, while Orca reads the processes, %s', async (_case, change) => {
    const pane = await hookedClaudePane()
    processTable.rows = paneProcesses(CLAUDE_PID, [running])
    await pane.print('\x1b]0;Login page\x07')
    processTable.onRead = () => change(pane)
    expect(await pane.start('Fix the logout page')).toMatchObject({ ok: false })
    expect(pane.write).not.toHaveBeenCalled()
    pane.db.close()
  })

  const failures: [string, () => Promise<never>][] = [
    ['fails', () => Promise.reject(new Error('unreadable'))],
    ['hangs', () => new Promise<never>(() => {})]
  ]
  const reads = ['the live check', 'the terminal lookup', 'the process list'] as const
  it.each(failures.flatMap(([how, read]) => reads.map((name) => [name, how, read] as const)))(
    'when %s %s, it answers no within a second and still waits for a wrapper to start its agent',
    async (name, _how, read) => {
      const pane = await hookedClaudePane()
      processTable.rows = paneProcesses(CLAUDE_PID, [running])
      await pane.print('\x1b]0;Login page\x07')
      const { agents, host, ptyHost } = pane.runtime.parts
      if (name === 'the live check') {
        vi.spyOn(host.inputs, 'checkHookAgentPresence', 'get').mockReturnValue(read)
      } else if (name === 'the terminal lookup') {
        vi.spyOn(ptyHost.ptyController!, 'listProcesses').mockImplementation(read)
      } else {
        processTable.onRead = read
      }
      vi.useFakeTimers()
      const plain = agents.isTerminalRunningAgent(SECOND_TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await Promise.race([plain, 'still waiting'])).toBe(false)

      vi.spyOn(ptyHost.ptyController!, 'getForegroundProcess')
        .mockResolvedValueOnce('node')
        .mockResolvedValue('claude')
      const wrapped = agents.isTerminalRunningAgent(SECOND_TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(1_500)
      expect(await Promise.race([wrapped, 'still waiting'])).toBe(true)
      vi.useRealTimers()
      pane.db.close()
    }
  )

  it('takes no task on a version file name alone, without a hook record', async () => {
    const pane = await hookedClaudePane()
    pane.hook.reported = false
    processTable.rows = paneProcesses(CLAUDE_PID, [
      claude('/Users/me/.local/share/claude/versions/2.1.358')
    ])
    await pane.print('\x1b]0;Login page\x07')
    expect(await pane.start('Fix the logout page')).toMatchObject({
      ok: false,
      error: { code: 'agent_unconfigured' }
    })
    pane.db.close()
  })
})

function dispatchIdOf(result: unknown): string {
  assert(
    typeof result === 'object' &&
      result !== null &&
      'dispatchId' in result &&
      typeof result.dispatchId === 'string'
  )
  return result.dispatchId
}
