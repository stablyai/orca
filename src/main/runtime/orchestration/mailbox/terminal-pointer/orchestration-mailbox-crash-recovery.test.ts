import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import { hasAutomaticInstallBlockingWork } from '../../../../updater/lifecycle/automatic-install-blocking-work'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
  SECOND_PTY_ID,
  SECOND_TAB_ID,
  SECOND_TERMINAL_HANDLE,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'
import { registerBoundPty } from '../../../terminal/layout/bind-first-pane.test-fixture'
import { checkBoundMailbox } from './orchestration-mailbox-check.test-fixture'

import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { MAILBOX_POINTER_ENTER_ATTEMPTED } from '../../db/messages/mailbox-pointer-enter-state'

// A Windows host holds a pointer's Enter back longer than this test waits.
vi.mock('../../../terminal/input/pty-write-host-platform', () => ({
  resolvePtyWriteHostPlatform: () => 'darwin'
}))
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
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
    await runtime.parts.queries.listTerminals()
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
    runtime.parts.mail.notifyMessageArrived(report.to_handle, report.type)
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
    first.runtime.parts.ptyHost.setPtyController({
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
    runtime.parts.records.registerPreAllocatedHandleForPty(SECOND_PTY_ID, SECOND_TERMINAL_HANDLE)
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

  it('refuses to inject a brief into the bare shell an exited agent left its title in, once a later read finds the shell', async () => {
    vi.useFakeTimers()
    const db = new OrchestrationDb(':memory:')
    // A command typed ahead runs as the agent quits, so the read at the finish mark sees it, not the shell.
    const front: { foregroundKind: 'shell' | 'non-shell'; processName: string } = {
      foregroundKind: 'non-shell',
      processName: 'sleep'
    }
    const { runtime, write } = await createRuntime(db, {
      headless: true,
      foregroundProcess: 'bash',
      foregroundObservation: front
    })
    registerBoundPty(runtime, SECOND_PTY_ID, WORKTREE_ID, null, {
      tabId: SECOND_TAB_ID,
      leafId: SECOND_LEAF_ID,
      incarnationId: 'second-pane-incarnation',
      freshSpawn: true,
      launchedAgent: 'claude',
      agentLaunchAuthority: { launchToken: 'launch-token-2', launchAgent: 'claude' }
    })
    runtime.registerPreAllocatedHandleForPty(SECOND_PTY_ID, SECOND_TERMINAL_HANDLE)
    runtime.parts.ingestion.onPtyData(SECOND_PTY_ID, '\x1b]133;C\x07\x1b]0;✳ Claude Code\x07', 1)
    runtime.parts.ingestion.onPtyData(SECOND_PTY_ID, '\x1b]133;D;0\x07', 2)
    await vi.advanceTimersByTimeAsync(0)
    front.foregroundKind = 'shell'
    front.processName = 'bash'
    // Past every later read, so the case does not depend on when the first one comes.
    await vi.advanceTimersByTimeAsync(8_000)
    const run = createBoundRun(db, 'dispatch to a pane whose agent quit behind a typed command')
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    const pending = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'req-dispatch-leftover-title',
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
    // An accepted dispatch types the brief and waits for the composer before Enter; run past that wait.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await pending).toMatchObject({ ok: false, error: { code: 'inject_rejected' } })
    expect(write).not.toHaveBeenCalled()
    db.close()
  })
})
