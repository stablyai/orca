import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { peerCoordinatorCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { openRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../../../../orchestration/db/remote-owned/remote-placements'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt,
  workerIncarnation,
  workerPaneKey
} from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'
import {
  coordinatorKeepOpenByDefault,
  createAutomationKeepWorkersOpenLookup
} from './worker-keep-open-default'

const HOME_SESSION = testOrcaSessionId('6a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a42')
const HOME_ADDRESS = formatOrcaSessionAddress(HOME_SESSION)

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-keep',
    name: 'Keep workers open automation',
    prompt: 'Fix issues',
    precheck: null,
    agentId: 'codex',
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'repo::worktree',
    baseBranch: null,
    reuseSession: false,
    keepWorkersOpen: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1_700_000_000_000,
    enabled: true,
    nextRunAt: 1_700_000_000_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

function makeRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-keep',
    title: 'Run 1',
    scheduledFor: 1_700_000_000_000,
    status: 'dispatched',
    trigger: 'scheduled',
    workspaceId: 'repo::worktree',
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_700_000_000_000,
    dispatchedAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    ...overrides
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('worker keep-open federation provenance and terminal reuse', () => {
  it('propagates forwarded peer automationKeepWorkersOpen to remote helpers without making explicit keepOpen inheritable', async () => {
    const { db, runtime, activeRunId } = createWorkerReleaseFixture()
    try {
      // Remote host has zero local automations.
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([])
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([])

      const helperHandle = 'term_helper'
      const helperPaneKey = 'tab_helper:dddddddd-dddd-4ddd-8ddd-dddddddddddd'
      const helperIncarnation = 'pty-helper:33333333-3333-4333-8333-333333333333'
      vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
        handle === helperHandle
          ? helperPaneKey
          : handle === 'term_coord'
            ? coordinatorPaneKey
            : handle === 'term_worker'
              ? workerPaneKey
              : null
      )
      vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation((handle) =>
        handle === helperHandle
          ? helperIncarnation
          : handle === 'term_worker'
            ? workerIncarnation
            : null
      )
      vi.mocked(runtime.parts.orchestration.getOrchestrationDispatchAuthority).mockImplementation(
        (handle) =>
          handle === helperHandle
            ? {
                runtimeId: runtime.parts.host.getRuntimeId(),
                terminalHandle: handle,
                ptyId: 'pty-helper',
                worktreeId: 'repo::worktree',
                paneKey: helperPaneKey,
                processIncarnation: helperIncarnation,
                launchTokenHash: null,
                hostScope: { kind: 'local', hostId: 'local' }
              }
            : handle === 'term_worker'
              ? {
                  runtimeId: runtime.parts.host.getRuntimeId(),
                  terminalHandle: handle,
                  ptyId: 'pty-worker',
                  worktreeId: 'repo::worktree',
                  paneKey: workerPaneKey,
                  processIncarnation: workerIncarnation,
                  launchTokenHash: null,
                  hostScope: { kind: 'local', hostId: 'local' }
                }
              : null
      )

      const peerCaller = peerCoordinatorCaller({
        conversation_id: 'conv-peer-1',
        run_id: activeRunId,
        peer_fingerprint: 'home-fp',
        home_run_id: 'home-run-1',
        home_label: 'Home Orca',
        state: 'open',
        created_at: '2026-01-01T00:00:00.000Z'
      })
      const fromAutomation = await startWorker(
        {
          from: peerCaller.address,
          worktree: 'id:repo::worktree',
          spec: 'Remote worker from automation',
          agent: 'codex',
          automationKeepWorkersOpen: true
        },
        { runtime, orchestrationCaller: peerCaller }
      )
      expect(isStartReceipt(fromAutomation)).toBe(true)
      if (!isStartReceipt(fromAutomation)) {
        return
      }
      expect(fromAutomation).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      const firstResource = db.workerTerminals.getWorkerTerminalResourceByOwner(
        fromAutomation.dispatchId
      )
      expect(firstResource?.release_state).toBe('retained')
      expect(firstResource?.retained_reason).toBe('automation_keep_open')

      // Helper started by that remote worker inherits keep-open even with no local automations.
      vi.mocked(runtime.parts.launches.createTerminal).mockResolvedValueOnce({
        handle: helperHandle,
        worktreeId: 'repo::worktree',
        title: 'helper'
      })
      const helper = await startWorker(
        { from: 'term_worker', spec: 'Helper of remote automation worker', agent: 'codex' },
        { runtime }
      )
      expect(helper).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      if (isStartReceipt(helper)) {
        const helperResource = db.workerTerminals.getWorkerTerminalResourceByOwner(
          helper.dispatchId
        )
        expect(helperResource?.release_state).toBe('retained')
        expect(helperResource?.retained_reason).toBe('automation_keep_open')
        const helperDispatch = db.dispatches.getDispatchContextById(helper.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: helperDispatch.task_id,
          dispatchId: helper.dispatchId,
          outcome: 'succeeded',
          result: 'Helper done'
        })
      }
      const firstDispatch = db.dispatches.getDispatchContextById(fromAutomation.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: firstDispatch.task_id,
        dispatchId: fromAutomation.dispatchId,
        outcome: 'succeeded',
        result: 'Parent done'
      })

      // Contrast: a one-off explicit keepOpen: true worker retains itself, NOT its helpers.
      const oneOff = await startWorker(
        {
          from: peerCaller.address,
          worktree: 'id:repo::worktree',
          spec: 'One-off remote keepOpen worker',
          agent: 'codex',
          keepOpen: true
        },
        { runtime, orchestrationCaller: peerCaller }
      )
      expect(isStartReceipt(oneOff)).toBe(true)
      if (!isStartReceipt(oneOff)) {
        return
      }
      expect(oneOff).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      const oneOffResource = db.workerTerminals.getWorkerTerminalResourceByOwner(oneOff.dispatchId)
      expect(oneOffResource?.retained_reason).toBe('user_requested')

      vi.mocked(runtime.parts.launches.createTerminal).mockResolvedValueOnce({
        handle: helperHandle,
        worktreeId: 'repo::worktree',
        title: 'one-off-helper'
      })
      const oneOffHelper = await startWorker(
        { from: 'term_worker', spec: 'Helper of one-off worker', agent: 'codex' },
        { runtime }
      )
      expect(oneOffHelper).toMatchObject({ state: 'ready', keepOpenByDefault: false })
      if (isStartReceipt(oneOffHelper)) {
        const helperDispatch = db.dispatches.getDispatchContextById(oneOffHelper.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: helperDispatch.task_id,
          dispatchId: oneOffHelper.dispatchId,
          outcome: 'succeeded',
          result: 'Done'
        })
      }
      const oneOffDispatch = db.dispatches.getDispatchContextById(oneOff.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: oneOffDispatch.task_id,
        dispatchId: oneOff.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })

      // Non-peer callers cannot spoof automationKeepWorkersOpen.
      const spoofed = await startWorker(
        {
          from: 'term_coord',
          spec: 'Local non-peer spoof attempt',
          agent: 'codex',
          automationKeepWorkersOpen: true
        },
        { runtime }
      )
      expect(spoofed).toMatchObject({ state: 'ready', keepOpenByDefault: false })
    } finally {
      db.close()
    }
  })

  it('retains home-side provenance for remote-owned dispatches so retries inherit keep-open after the automation run ends', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.runs.createRun({
        objective: 'Remote retry provenance',
        coordinatorHandle: HOME_ADDRESS,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: HOME_SESSION
      })
      const link = openRemoteRunLink(
        db,
        run.id,
        {
          environmentId: 'env-remote',
          name: 'Remote Box',
          peerFingerprint: 'peer-fp',
          homePeerFingerprint: 'home-fp',
          pairingRevision: 1
        },
        () => {}
      )
      const reserved = reserveRemotePlacement(db, {
        link,
        taskId: 'task_remote_1',
        requestKey: 'req-remote-1',
        creator: { kind: 'session', orcaSessionId: HOME_SESSION },
        automationKeepWorkersOpen: true,
        create: { spec: 'Run remotely' }
      })
      const recorded = recordRemoteStart(db, {
        conversationId: link.conversation_id,
        taskId: reserved.task.id,
        dispatchId: 'ctx_remote_1',
        requestKey: 'req-remote-1'
      })
      expect(recorded).toBeDefined()

      // Automation run is now completed; shared Home Chat has no active run and no conversation stamp.
      const lookup = createAutomationKeepWorkersOpenLookup(
        {
          list: () => [
            makeAutomation({
              id: 'auto-remote',
              keepWorkersOpen: true,
              bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
            })
          ],
          listRuns: () => [
            makeRun({
              id: 'run-finished',
              automationId: 'auto-remote',
              status: 'completed',
              chatSessionId: HOME_SESSION
            })
          ]
        },
        db
      )

      expect(
        coordinatorKeepOpenByDefault(
          db,
          'current',
          {
            orcaSessionId: HOME_SESSION,
            paneKey: null,
            creatorDispatchId: null,
            retryOfDispatchId: 'ctx_remote_1'
          },
          () => true,
          { automationKeepWorkersOpen: lookup }
        )
      ).toBe(true)
    } finally {
      db.close()
    }
  })

  it('retains reused Orca-owned terminals on keepOpen: true, clears automation retention on keepOpen: false, preserves user retention, and ignores external terminals', async () => {
    const { db, runtime, startSettledWorker } = createWorkerReleaseFixture()
    try {
      // 1. Reusing a settled Orca-owned worker with explicit terminal + keepOpen: true retains it.
      const initial = await startSettledWorker('succeeded')
      const reusedKeep = await startWorker(
        {
          from: 'term_coord',
          spec: 'Reuse owned terminal with keepOpen: true',
          terminal: 'term_worker',
          keepOpen: true
        },
        { runtime }
      )
      expect(isStartReceipt(reusedKeep)).toBe(true)
      if (!isStartReceipt(reusedKeep)) {
        return
      }
      expect(reusedKeep).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      const reusedKeepDispatch = db.dispatches.getDispatchContextById(reusedKeep.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: reusedKeepDispatch.task_id,
        dispatchId: reusedKeep.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })
      const afterKeep = db.workerTerminals.getWorkerTerminalResourceByOwner(reusedKeep.dispatchId)
      expect(afterKeep?.ownership_state).toBe('owned')
      expect(afterKeep?.release_state).toBe('retained')
      expect(afterKeep?.retained_reason).toBe('user_requested')
      expect(afterKeep?.auto_release_at).toBeNull()

      // 2. Reusing a user_requested worker with explicit keepOpen: false preserves user retention.
      const tryClearUserRequested = await startWorker(
        {
          from: 'term_coord',
          spec: 'Reuse user-requested worker with keepOpen: false',
          terminal: 'term_worker',
          keepOpen: false
        },
        { runtime }
      )
      expect(isStartReceipt(tryClearUserRequested)).toBe(true)
      if (!isStartReceipt(tryClearUserRequested)) {
        return
      }
      const userReqDispatch = db.dispatches.getDispatchContextById(
        tryClearUserRequested.dispatchId
      )!
      db.workerReports.settleWorkerReport({
        taskId: userReqDispatch.task_id,
        dispatchId: tryClearUserRequested.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })
      const stillUserRequested = db.workerTerminals.getWorkerTerminalResourceByOwner(
        tryClearUserRequested.dispatchId
      )
      expect(stillUserRequested?.release_state).toBe('retained')
      expect(stillUserRequested?.retained_reason).toBe('user_requested')
      expect(stillUserRequested?.auto_release_at).toBeNull()

      // 3. Reusing a user_kept worker with explicit keepOpen: false also preserves user retention.
      db.db
        .prepare(
          "UPDATE worker_terminal_resources SET release_state = 'retained', retained_reason = 'user_kept' WHERE owner_dispatch_id = ?"
        )
        .run(tryClearUserRequested.dispatchId)
      const tryClearUserKept = await startWorker(
        {
          from: 'term_coord',
          spec: 'Reuse user-kept worker with keepOpen: false',
          terminal: 'term_worker',
          keepOpen: false
        },
        { runtime }
      )
      expect(isStartReceipt(tryClearUserKept)).toBe(true)
      if (!isStartReceipt(tryClearUserKept)) {
        return
      }
      const userKeptDispatch = db.dispatches.getDispatchContextById(tryClearUserKept.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: userKeptDispatch.task_id,
        dispatchId: tryClearUserKept.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })
      const stillUserKept = db.workerTerminals.getWorkerTerminalResourceByOwner(
        tryClearUserKept.dispatchId
      )
      expect(stillUserKept?.release_state).toBe('retained')
      expect(stillUserKept?.retained_reason).toBe('user_kept')
      expect(stillUserKept?.auto_release_at).toBeNull()

      // 4. An automation-retained worker uses automation_keep_open and CAN be cleared by explicit keepOpen: false.
      db.db
        .prepare(
          "UPDATE worker_terminal_resources SET release_state = 'not_requested', retained_reason = NULL WHERE owner_dispatch_id = ?"
        )
        .run(tryClearUserKept.dispatchId)
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([
        makeAutomation({ id: 'auto-term-reuse', keepWorkersOpen: true })
      ])
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([
        makeRun({
          id: 'run-term-reuse',
          automationId: 'auto-term-reuse',
          sessionKind: 'terminal',
          terminalPaneKey: coordinatorPaneKey
        })
      ])
      const autoReused = await startWorker(
        {
          from: 'term_coord',
          spec: 'Automation reuses owned terminal',
          terminal: 'term_worker'
        },
        { runtime }
      )
      expect(isStartReceipt(autoReused)).toBe(true)
      if (!isStartReceipt(autoReused)) {
        return
      }
      const autoReusedDispatch = db.dispatches.getDispatchContextById(autoReused.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: autoReusedDispatch.task_id,
        dispatchId: autoReused.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })
      const autoRetained = db.workerTerminals.getWorkerTerminalResourceByOwner(
        autoReused.dispatchId
      )
      expect(autoRetained?.release_state).toBe('retained')
      expect(autoRetained?.retained_reason).toBe('automation_keep_open')
      expect(autoRetained?.auto_release_at).toBeNull()

      const clearedByFalse = await startWorker(
        {
          from: 'term_coord',
          spec: 'Explicit keepOpen: false clears inherited automation retention',
          terminal: 'term_worker',
          keepOpen: false
        },
        { runtime }
      )
      expect(isStartReceipt(clearedByFalse)).toBe(true)
      if (!isStartReceipt(clearedByFalse)) {
        return
      }
      expect(clearedByFalse).toMatchObject({ state: 'ready', keepOpenByDefault: false })
      const clearedDispatch = db.dispatches.getDispatchContextById(clearedByFalse.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: clearedDispatch.task_id,
        dispatchId: clearedByFalse.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })
      const afterClear = db.workerTerminals.getWorkerTerminalResourceByOwner(
        clearedByFalse.dispatchId
      )
      expect(afterClear?.release_state).toBe('not_requested')
      expect(afterClear?.retained_reason).toBeNull()
      expect(afterClear?.auto_release_at).not.toBeNull()

      // 5. A genuinely external terminal stays external even when keepOpen: true is requested.
      const externalHandle = 'term_external'
      const externalPaneKey = 'tab_ext:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      const externalIncarnation = 'pty-ext:22222222-2222-4222-8222-222222222222'
      vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
        handle === externalHandle
          ? externalPaneKey
          : handle === 'term_coord'
            ? coordinatorPaneKey
            : handle === 'term_worker'
              ? workerPaneKey
              : null
      )
      vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation((handle) =>
        handle === externalHandle
          ? externalIncarnation
          : handle === 'term_worker'
            ? workerIncarnation
            : null
      )
      vi.mocked(runtime.parts.orchestration.getOrchestrationDispatchAuthority).mockImplementation(
        (handle) =>
          handle === externalHandle
            ? {
                runtimeId: runtime.parts.host.getRuntimeId(),
                terminalHandle: handle,
                ptyId: 'pty-ext',
                worktreeId: 'repo::worktree',
                paneKey: externalPaneKey,
                processIncarnation: externalIncarnation,
                launchTokenHash: null,
                hostScope: { kind: 'local', hostId: 'local' }
              }
            : handle === 'term_worker'
              ? {
                  runtimeId: runtime.parts.host.getRuntimeId(),
                  terminalHandle: handle,
                  ptyId: 'pty-worker',
                  worktreeId: 'repo::worktree',
                  paneKey: workerPaneKey,
                  processIncarnation: workerIncarnation,
                  launchTokenHash: null,
                  hostScope: { kind: 'local', hostId: 'local' }
                }
              : null
      )
      const externalRun = await startWorker(
        {
          from: 'term_coord',
          spec: 'Reuse genuinely external terminal with keepOpen: true',
          terminal: externalHandle,
          keepOpen: true
        },
        { runtime }
      )
      expect(isStartReceipt(externalRun)).toBe(true)
      if (!isStartReceipt(externalRun)) {
        return
      }
      const externalResource = db.workerTerminals.getWorkerTerminalResourceByOwner(
        externalRun.dispatchId
      )
      expect(externalResource?.ownership_state).toBe('external')
      expect(externalResource?.retained_reason).toBe('external_terminal')
      expect(initial.dispatchId).toBeTruthy()
    } finally {
      db.close()
    }
  })
})
