import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { RuntimeNotifier } from '../../../client/events/runtime-notifier-contract'
import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { SleptMailRecord } from './mail-wake-obligation'
import { SleptMailboxWake } from './slept-mailbox-wake'

const paneKey = 'tab:11111111-1111-4111-8111-111111111111'
const record: SleepingAgentSessionRecord = {
  paneKey,
  tabId: 'tab',
  worktreeId: 'folder:workspace',
  agent: 'codex',
  providerSession: { key: 'session_id', id: 'conversation' },
  prompt: 'coordinate',
  state: 'done',
  origin: 'worktree-sleep',
  capturedAt: 1,
  updatedAt: 1
}
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

const mailNotifier = (
  resume: RuntimeNotifier['resumeSleepingAgents'],
  bell?: RuntimeNotifier['sleepingMailChanged']
): RuntimeNotifier => ({
  worktreesChanged: vi.fn(),
  reposChanged: vi.fn(),
  activateWorktree: vi.fn(),
  createTerminal: vi.fn(),
  splitTerminal: vi.fn(),
  renameTerminal: vi.fn(),
  focusTerminal: vi.fn(),
  closeTerminal: vi.fn(),
  terminalFitOverrideChanged: vi.fn(),
  terminalDriverChanged: vi.fn(),
  resumeSleepingAgents: resume,
  sleepingMailChanged: bell
})

it('wakes only the automatic sleeper owed deliverable mail, coalesces it, and retries a failed wake on availability', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'Coordinate',
      coordinatorHandle: 'term_old',
      coordinatorPaneKey: paneKey
    })
    const mailbox = `run:${run.id}`
    let sleeping: SleptMailRecord | null = record
    let releaseSleep: () => void = () => {}
    let sleep = new Promise<void>((resolve) => {
      releaseSleep = resolve
    })
    let wakeSucceeded = true
    const wake = vi.fn(async (target: SleepingAgentSessionRecord) => {
      expect(target.paneKey).toBe('tab:11111111-1111-4111-8111-111111111111')
      return wakeSucceeded
    })
    const delivery = new SleptMailboxWake({
      db: () => db,
      record: () => sleeping,
      waiters: () => undefined,
      prepare: () => sleep,
      wake
    })
    delivery.request(mailbox)
    await settled()
    expect(wake).not.toHaveBeenCalled()

    const first = db.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: mailbox,
      subject: 'done'
    })
    delivery.request('term_old')
    delivery.request(mailbox)
    delivery.request(mailbox)
    await settled()
    expect(wake).not.toHaveBeenCalled()
    releaseSleep()
    await settled()
    expect(wake).toHaveBeenCalledTimes(1)
    expect(db.inbox.getMessageById(first.id)?.read).toBe(0)
    delivery.request(mailbox)
    await settled()
    expect(wake).toHaveBeenCalledTimes(1)

    const burst = Array.from({ length: 50 }, () =>
      db.messages.insertMessage({ runId: run.id, from: 'worker', to: mailbox, subject: 'burst' })
    )
    delivery.request(mailbox)
    await settled()
    expect(wake).toHaveBeenCalledTimes(2)
    const beyondBatch = db.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: mailbox,
      subject: 'after a full unconsumed batch'
    })
    delivery.request(mailbox)
    await settled()
    expect(wake).toHaveBeenCalledTimes(3)
    db.inbox.markAsRead([first.id, beyondBatch.id, ...burst.map((message) => message.id)], {
      kind: 'orca'
    })
    const second = db.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: mailbox,
      subject: 'more'
    })
    sleeping = { ...record, restoreOnTabOpenOnly: true }
    delivery.request(mailbox)
    sleeping = { ...record, state: 'working' }
    delivery.request(mailbox)
    await settled()
    expect(wake).toHaveBeenCalledTimes(3)

    // A sleep record can arrive after mail and the PTY's exit have already been processed.
    sleeping = null
    delivery.request(mailbox)
    await settled()
    sleeping = record
    sleep = Promise.resolve()
    wakeSucceeded = false
    delivery.request(mailbox)
    await settled()
    expect(wake).toHaveBeenCalledTimes(4)
    expect(db.inbox.getMessageById(second.id)?.read).toBe(0)
    wakeSucceeded = true
    delivery.request(mailbox)
    await settled()
    // A failed wake waits for an availability edge rather than retrying on every notice.
    expect(wake).toHaveBeenCalledTimes(4)
    delivery.retryFailed()
    delivery.request(mailbox)
    await settled()
    expect(wake).toHaveBeenCalledTimes(5)

    db.inbox.markAsRead([second.id], { kind: 'orca' })
    const third = db.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: mailbox,
      subject: 'checked during sleep'
    })
    sleep = new Promise<void>((resolve) => {
      releaseSleep = resolve
    })
    delivery.request(mailbox)
    db.inbox.markAsRead([third.id], { kind: 'orca' })
    releaseSleep()
    await settled()
    expect(wake).toHaveBeenCalledTimes(5)
  } finally {
    db.close()
  }
})

it('suppresses a definitively confirmed late wake only for its obligation and releases consumed mailbox retention', async () => {
  const db = new OrchestrationDb(':memory:')
  let sleeping: SleepingAgentSessionRecord | null = record
  const wake = vi.fn(async () => false)
  const delivery = new SleptMailboxWake({
    db: () => db,
    record: () => sleeping,
    waiters: () => undefined,
    prepare: async () => {},
    wake
  })
  try {
    const run = db.runs.createRun({
      objective: 'late confirmation',
      coordinatorHandle: 'term_old',
      coordinatorPaneKey: paneKey
    })
    const mailbox = `run:${run.id}`
    const message = db.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: mailbox,
      subject: 'done'
    })
    delivery.request(mailbox)
    await settled()
    const retained: SleptMailRecord = { ...record, mailWake: { id: 'obligation', startedAt: 100 } }
    sleeping = retained
    delivery.confirmed({ ...retained, capturedAt: 2 })
    expect(delivery.failedToWake(retained)).toBe(true)
    delivery.confirmed(retained)
    delivery.request(mailbox)
    await settled()
    expect(wake).toHaveBeenCalledTimes(1)
    sleeping = null
    delivery.refresh(mailbox)
    sleeping = record
    delivery.request(mailbox)
    await settled()
    expect(wake).toHaveBeenCalledTimes(1)
    db.inbox.markAsRead([message.id], { kind: 'orca' })
    delivery.refresh(mailbox)
    expect(delivery.failedToWake(retained)).toBe(false)
    expect(delivery.heldWorktrees()).toEqual([])

    for (let i = 0; i < 20; i++) {
      sleeping = record
      wake.mockResolvedValueOnce(i % 2 === 0)
      const nextRun = db.runs.createRun({
        objective: 'retention',
        coordinatorHandle: 'term_old',
        coordinatorPaneKey: paneKey
      })
      const handle = `run:${nextRun.id}`
      const row = db.messages.insertMessage({
        runId: nextRun.id,
        from: 'worker',
        to: handle,
        subject: 'done'
      })
      delivery.request(handle)
      await settled()
      db.inbox.markAsRead([row.id], { kind: 'orca' })
      delivery.refresh(handle)
    }
    expect(wake).toHaveBeenCalledTimes(21)
    expect(delivery.failedToWake(record)).toBe(false)
    expect(delivery.heldWorktrees()).toEqual([])
  } finally {
    db.close()
  }
})

it('releases a restart-orphaned launch or an unlaunched claim and wakes the pane for its mail', async () => {
  // After a restart, main's restored-mail repoint redelivers waiting mail, which wakes the sleeper.
  for (const launched of [true, false]) {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const db = new OrchestrationDb(':memory:')
    const slept = { ...record, worktreeId: 'repo::/workspace' }
    db.mailWakeAttempts.claimMailWake(slept, 'claim', 100)
    if (launched) {
      db.mailWakeAttempts.recordMailWakeLaunch(paneKey, 'claim', {
        ptyId: 'pty-old',
        incarnationId: 'incarnation',
        launchToken: 'token'
      })
    }
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      sleepingAgentSessionsByPaneKey: { [paneKey]: slept }
    }
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => ['local'],
        onWorkspaceSessionWritten: () => () => {}
      })
    )
    const resume = vi.fn(
      async (_workspace: string, _pane?: string, prepare?: boolean) => prepare === true
    )
    try {
      const run = db.runs.createRun({
        objective: 'restart',
        coordinatorHandle: 'term_old',
        coordinatorPaneKey: paneKey
      })
      db.messages.insertMessage({
        runId: run.id,
        from: 'worker',
        to: `run:${run.id}`,
        subject: 'done'
      })
      runtime.parts.crew.setOrchestrationDb(db)
      runtime.parts.window.setNotifier(mailNotifier(resume))
      runtime.parts.graph.syncWindowGraph(1, { tabs: [], leaves: [] })
      runtime.parts.resume.retrySleptMailboxWakes()
      await vi.advanceTimersByTimeAsync(2_500)
      await settled()
      await settled()
      // Neither the never-launched claim nor a launch whose process is gone holds the mail.
      expect(
        resume.mock.calls.filter((call) => call[2] !== true).map((call) => call.slice(0, 2))
      ).toEqual([['repo::/workspace', paneKey]])
      // The refused relaunch leaves no claim behind, so a later edge can try again.
      expect(db.mailWakeAttempts.listMailWakeAttempts()).toEqual([])
    } finally {
      vi.useRealTimers()
      runtime.parts.window.setNotifier(null)
      db.close()
    }
  }
})
