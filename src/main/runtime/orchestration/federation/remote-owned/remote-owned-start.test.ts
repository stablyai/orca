import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import {
  ORCHESTRATION_AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { OrchestrationError } from '../../orchestration-error'
import { OrchestrationDb } from '../../db/orchestration-db'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import { sendResult } from '../federation-send-interrupt-capability'
import {
  forwardedAutomationKeepWorkersOpen,
  serverStartOptions,
  startRemoteOwnedWorker,
  type forwardedChatLineage
} from './remote-owned-start'

type Runtime = Parameters<typeof forwardedChatLineage>[0]
type Caller = Parameters<typeof forwardedChatLineage>[3]
type Server = Parameters<typeof forwardedAutomationKeepWorkersOpen>[1]

/** Reads the agent-home list and answers the server's status probe; nothing else of the runtime. */
function runtimeWith(serverCapabilities: string[]): Runtime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage read and the capability probe use only these members.
  return {
    parts: {
      bots: { records: { list: () => [{ folderWorkspaceId: 'home-1' }] } },
      orchestration: {
        callOrchestrationWorkerServer: async () => ({
          runtimeId: 'server-runtime',
          capabilities: serverCapabilities
        })
      }
    }
  } as unknown as Runtime
}

function session(workspaceId: string): Caller {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: membership reads only the session's workspace.
  return { sessionId: 'session-1', workspaceId } as unknown as Caller
}

describe('a chat-lineage start on a paired server', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => db.close())

  it('is honoured on the server only from the paired Orca coordinating the Run', () => {
    const runtime = runtimeWith([])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the caller kind is read for a paired claim.
    const peer = { kind: 'peer' } as Caller
    const claim = { chatLineage: true } as const
    expect(startsInChatLineage(runtime, db, claim, peer)).toBe(true)
    expect(startsInChatLineage(runtime, db, claim, session('folder:elsewhere'))).toBe(false)
    expect(startsInChatLineage(runtime, db, {}, peer)).toBe(false)
  })

  it('forwards dedicated automationKeepWorkersOpen to capable servers and falls back to keepOpen on older servers', async () => {
    const server: Server = {
      environmentId: 'env-1',
      name: 'Remote',
      peerFingerprint: 'peer-fp',
      homePeerFingerprint: 'home-fp',
      pairingRevision: 1
    }
    const capableRuntime = runtimeWith([
      ORCHESTRATION_AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY
    ])
    const olderRuntime = runtimeWith([])

    await expect(
      forwardedAutomationKeepWorkersOpen(capableRuntime, server, undefined, true)
    ).resolves.toEqual({ automationKeepWorkersOpen: true })
    await expect(
      forwardedAutomationKeepWorkersOpen(capableRuntime, server, false, true)
    ).resolves.toEqual({ automationKeepWorkersOpen: true })
    await expect(
      forwardedAutomationKeepWorkersOpen(olderRuntime, server, undefined, true)
    ).resolves.toEqual({ keepOpen: true })
    await expect(
      forwardedAutomationKeepWorkersOpen(olderRuntime, server, false, true)
    ).resolves.toEqual({})
    await expect(
      forwardedAutomationKeepWorkersOpen(capableRuntime, server, true, false)
    ).resolves.toEqual({})

    expect(
      serverStartOptions({
        from: 'term_coord',
        spec: 'Task',
        automationKeepWorkersOpen: true
      })
    ).not.toHaveProperty('automationKeepWorkersOpen')
  })

  it('reuses saved reservation automationKeepWorkersOpen on same-key resends after the automation turn ends', async () => {
    const home = createWorkerReleaseFixture()
    const server = createWorkerReleaseFixture()
    try {
      const automation: Automation = {
        id: 'auto-keep',
        name: 'Nightly fix',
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
        keepWorkersOpen: true,
        timezone: 'UTC',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: 1_700_000_000_000,
        enabled: true,
        nextRunAt: 1_700_000_000_000,
        missedRunPolicy: 'run_once_within_grace',
        missedRunGraceMinutes: 720,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      }
      const runningAutomationRun: AutomationRun = {
        id: 'run-auto-1',
        automationId: 'auto-keep',
        title: 'Run 1',
        scheduledFor: 1_700_000_000_000,
        status: 'dispatched',
        trigger: 'scheduled',
        workspaceId: 'repo::worktree',
        sessionKind: 'terminal',
        chatSessionId: null,
        terminalSessionId: null,
        terminalPaneKey: coordinatorPaneKey,
        terminalPtyId: null,
        outputSnapshot: null,
        precheckResult: null,
        usage: null,
        error: null,
        startedAt: 1_700_000_000_000,
        dispatchedAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000
      }
      const listSpy = vi
        .spyOn(home.runtime.parts.commands.automations, 'list')
        .mockReturnValue([automation])
      const listRunsSpy = vi
        .spyOn(home.runtime.parts.commands.automations, 'listRuns')
        .mockReturnValue([runningAutomationRun])

      vi.spyOn(
        home.runtime.parts.orchestration,
        'ensureOrchestrationFederationRelay'
      ).mockImplementation(() => {})
      vi.spyOn(
        home.runtime.parts.orchestration,
        'resolveOrchestrationWorkerServer'
      ).mockResolvedValue({
        environmentId: 'env_server',
        name: 'server',
        peerFingerprint: 'fp_server',
        homePeerFingerprint: 'fp_home',
        pairingRevision: 1
      })
      const dispatcher = new RpcDispatcher({
        runtime: server.runtime,
        methods: ORCHESTRATION_METHODS
      })
      const forwardedParams: unknown[] = []
      let dropFirstReply = true
      vi.spyOn(
        home.runtime.parts.orchestration,
        'callOrchestrationWorkerServer'
      ).mockImplementation(async (_server, method, params, _timeoutMs, envelope) => {
        if (method === 'status.get') {
          return {
            capabilities: [
              ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
              ORCHESTRATION_AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY
            ]
          }
        }
        forwardedParams.push(params)
        const answer = await dispatcher.dispatch(
          {
            id: 'start',
            authToken: 'fixture',
            method,
            params: JSON.parse(JSON.stringify(params)),
            ...envelope,
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
          },
          {
            authenticatedCallerFingerprint: 'fp_home',
            pairedDeviceId: 'device_home',
            clientKind: 'runtime'
          }
        )
        if (dropFirstReply) {
          dropFirstReply = false
          throw new OrchestrationError('operation_unknown', 'Timed out waiting for remote reply.')
        }
        return sendResult(answer)
      })

      const startParams = WorkerStartParams.parse({
        from: 'term_coord',
        on: 'server',
        worktree: 'id:repo::worktree',
        spec: 'Investigate remote failure',
        agent: 'codex',
        keepOpen: true,
        timeoutMs: 1_000
      })

      // First attempt executes on server with automationKeepWorkersOpen: true, then loses the reply.
      await expect(
        startRemoteOwnedWorker(home.runtime, startParams, { runtime: home.runtime }, 'req-idem-1')
      ).rejects.toThrow()

      // Automation is no longer active when the caller resends the same idempotent request key.
      listSpy.mockReturnValue([])
      listRunsSpy.mockReturnValue([])

      const replayed = await startRemoteOwnedWorker(
        home.runtime,
        startParams,
        { runtime: home.runtime },
        'req-idem-1'
      )
      expect(isStartReceipt(replayed)).toBe(true)
      expect(replayed).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      expect(forwardedParams).toHaveLength(2)
      expect(forwardedParams[0]).toMatchObject({
        keepOpen: true,
        automationKeepWorkersOpen: true
      })
      expect(forwardedParams[1]).toMatchObject({
        keepOpen: true,
        automationKeepWorkersOpen: true
      })
    } finally {
      vi.restoreAllMocks()
      home.db.close()
      server.db.close()
    }
  })
})
