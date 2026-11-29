import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  ORCHESTRATION_CHAT_LINEAGE_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import { withRetainedSessionOfRetry } from '../../../rpc/methods/orchestration/worker/start/retained-session-retry'
import { startWorker } from '../../../rpc/methods/orchestration/worker/worker-start-method'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { peerCoordinatorCaller } from '../../addressing/orchestration-caller-identity'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { remoteServerPin } from '../../db/remote-owned/remote-run-links'
import type { OrchestrationWorkerServer } from '../environment-transport'
import {
  forwardedChatLineage,
  serverStartOptions,
  startRemoteOwnedWorker
} from './remote-owned-start'

type Runtime = Parameters<typeof forwardedChatLineage>[0]
type Params = Parameters<typeof forwardedChatLineage>[2]
type Caller = Parameters<typeof forwardedChatLineage>[3]

const server = { environmentId: 'env-1', name: 'server', peerFingerprint: 'peer-1' }
// No --from: the creator resolves to none, so only the flag itself could make this a lineage.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage read and the option filter read only these fields.
const params = { spec: 'work', on: 'server', chatLineage: true } as Params

/** Reads the agent-home list and answers the server's status probe; nothing else of the runtime. */
function runtimeWith(serverCapabilities: string[]): Runtime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage read and the capability probe use only these members.
  return {
    bots: { list: () => [{ folderWorkspaceId: 'home-1' }] },
    callOrchestrationWorkerServer: async () => ({
      runtimeId: 'server-runtime',
      capabilities: serverCapabilities
    })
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

  it('carries the lineage only to a server that takes it, and only for a lineage caller', async () => {
    const home = session('folder:home-1')
    const takes = runtimeWith([ORCHESTRATION_CHAT_LINEAGE_RUNTIME_CAPABILITY])
    expect(await forwardedChatLineage(takes, db, params, home, server)).toEqual({
      chatLineage: true
    })
    expect(await forwardedChatLineage(runtimeWith([]), db, params, home, server)).toEqual({})
    // A caller outside any lineage cannot claim one by sending the flag itself.
    const elsewhere = session('folder:elsewhere')
    expect(await forwardedChatLineage(takes, db, params, elsewhere, server)).toEqual({})
    expect(serverStartOptions(params)).not.toHaveProperty('chatLineage')
    expect(serverStartOptions(params)).toMatchObject({ spec: 'work' })
  })

  it('is honoured on the server only from the paired Orca coordinating the Run', () => {
    const runtime = runtimeWith([])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the caller kind is read for a paired claim.
    const peer = { kind: 'peer' } as Caller
    const claim = { chatLineage: true } as const
    expect(startsInChatLineage(runtime, db, claim, peer)).toBe(true)
    expect(startsInChatLineage(runtime, db, claim, session('folder:elsewhere'))).toBe(false)
    expect(startsInChatLineage(runtime, db, {}, peer)).toBe(false)
  })
})

const PAIRED_SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

/** A Task this Orca placed on a server, whose attempt there failed with its session still held. */
async function withFailedAttemptOnServer(
  serverCapabilities: string[],
  test: (args: {
    home: WorkerReleaseFixture
    server: WorkerReleaseFixture
    failed: { taskId: string; dispatchId: string }
    startOnServer: (params: Record<string, unknown>, requestId: string) => Promise<unknown>
  }) => Promise<void>
): Promise<void> {
  const home = createWorkerReleaseFixture()
  const server = createWorkerReleaseFixture()
  try {
    vi.spyOn(home.runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    vi.spyOn(home.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(PAIRED_SERVER)
    vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_env, method, payload, _timeout, meta) => {
        if (method === 'status.get') {
          return { runtimeId: 'rt_server', capabilities: serverCapabilities }
        }
        const caller = peerCoordinatorCaller(
          server.db.admitPeerRun({
            peerFingerprint: 'fp_home',
            peerRun: meta!.orchestrationPeerRun!
          })
        )
        return startWorker(WorkerStartParams.parse({ ...Object(payload), from: caller.address }), {
          runtime: server.runtime,
          orchestrationCaller: caller
        })
      }
    )
    const startOnServer = (params: Record<string, unknown>, requestId: string) =>
      startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({
          from: 'term_coord',
          on: 'server',
          worktree: 'id:repo::worktree',
          ...params
        }),
        { runtime: home.runtime },
        requestId
      )
    const started = await startOnServer({ spec: 'server work', agent: 'codex' }, 'req_first')
    if (!isStartReceipt(started) || !('taskId' in started) || typeof started.taskId !== 'string') {
      throw new Error('expected a start receipt from the server')
    }
    const failed = { taskId: started.taskId, dispatchId: started.dispatchId }
    server.db.settleWorkerReport({ ...failed, outcome: 'failed', result: 'worker failed' })
    const conversationId = getRemoteDispatch(home.db, failed.dispatchId)!.conversation_id
    for (const item of server.db.listPendingFederationRelay(conversationId, 'to_home')) {
      importRemoteOwnedItem(home.db, remoteServerPin(PAIRED_SERVER), {
        conversationId,
        sequence: item.sequence,
        messageId: item.message_id,
        kind: item.kind,
        payload: item.payload
      })
    }
    expect(server.db.getWorkerTerminalResourceByOwner(failed.dispatchId)).toMatchObject({
      terminal_handle: 'term_worker',
      ownership_state: 'owned',
      release_state: 'not_requested'
    })
    vi.mocked(server.runtime.createTerminal).mockClear()
    await test({ home, server, failed, startOnServer })
  } finally {
    home.db.close()
    server.db.close()
  }
}

function serverStartCalls(home: WorkerReleaseFixture): unknown[] {
  return vi
    .mocked(home.runtime.callOrchestrationWorkerServer)
    .mock.calls.filter(([, method]) => method === 'orchestration.workerStart')
    .map(([, , payload]) => payload)
}

const RETAINED_SESSION_SERVER = [
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY
]

describe('a retry on a paired server in the retried Dispatch’s retained session', () => {
  afterEach(() => vi.restoreAllMocks())

  it('starts the retry in the same session there and leaves that session unreleased', async () => {
    await withFailedAttemptOnServer(RETAINED_SESSION_SERVER, async (paired) => {
      const { home, server, failed } = paired
      const retried = await paired.startOnServer(
        { task: failed.taskId, retryOf: failed.dispatchId, reuseRetainedSession: true },
        'req_same_session'
      )

      const sent = serverStartCalls(home).at(-1)
      expect(sent).toMatchObject({
        task: failed.taskId,
        retryOf: failed.dispatchId,
        reuseRetainedSession: true
      })
      expect(sent).not.toHaveProperty('agent')
      expect(sent).not.toHaveProperty('terminal')
      expect(retried).toMatchObject({ state: 'ready', taskId: failed.taskId })
      if (!isStartReceipt(retried)) {
        throw new Error('expected a start receipt')
      }
      // No fresh agent: the new Dispatch holds the failed attempt's own session.
      expect(server.runtime.createTerminal).not.toHaveBeenCalled()
      expect(server.db.getWorkerTerminalResourceByOwner(retried.dispatchId)).toMatchObject({
        terminal_handle: 'term_worker',
        release_state: 'not_requested'
      })
      expect(server.runtime.closeTerminal).not.toHaveBeenCalled()
    })
  })

  it('is refused before anything is sent by a server too old for it', async () => {
    const older = RETAINED_SESSION_SERVER.slice(0, 2)
    await withFailedAttemptOnServer(older, async ({ home, server, failed, startOnServer }) => {
      const before = serverStartCalls(home).length
      await expect(
        startOnServer(
          { task: failed.taskId, retryOf: failed.dispatchId, reuseRetainedSession: true },
          'req_older'
        )
      ).rejects.toThrow('too old to retry in a retained session')
      expect(serverStartCalls(home)).toHaveLength(before)
      expect(server.runtime.createTerminal).not.toHaveBeenCalled()
      expect(server.db.getWorkerTerminalResourceByOwner(failed.dispatchId)).toMatchObject({
        ownership_state: 'owned',
        release_state: 'not_requested'
      })
    })
  })

  it('is refused by the server, with no fresh agent, when the session is no longer retained', async () => {
    await withFailedAttemptOnServer(RETAINED_SESSION_SERVER, async (paired) => {
      const { server, failed } = paired
      server.db.requestWorkerTerminalRelease(failed.dispatchId)
      await expect(
        paired.startOnServer(
          { task: failed.taskId, retryOf: failed.dispatchId, reuseRetainedSession: true },
          'req_released'
        )
      ).rejects.toThrow(`Dispatch ${failed.dispatchId} has no retained session`)
      expect(server.runtime.createTerminal).not.toHaveBeenCalled()
      expect(server.db.getDispatchContext(failed.taskId)?.id).toBe(failed.dispatchId)
    })
  })

  it('still refuses --terminal with --on', async () => {
    await withFailedAttemptOnServer(
      RETAINED_SESSION_SERVER,
      async ({ home, failed, startOnServer }) => {
        const before = serverStartCalls(home).length
        await expect(
          startOnServer(
            { task: failed.taskId, retryOf: failed.dispatchId, terminal: 'term_worker' },
            'req_terminal'
          )
        ).rejects.toThrow(
          '--terminal names a terminal on this Orca, so it cannot be used with --on'
        )
        expect(serverStartCalls(home)).toHaveLength(before)
      }
    )
  })

  it('is refused for a start this computer runs itself', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const params = WorkerStartParams.parse({
        from: 'term_coord',
        task: 'task_1',
        retryOf: 'ctx_1',
        reuseRetainedSession: true
      })
      expect(() => withRetainedSessionOfRetry(db, params, undefined)).toThrow(
        'on this computer, pass the retained session with --terminal'
      )
      expect(() => withRetainedSessionOfRetry(db, { ...params, on: 'old' }, undefined)).toThrow(
        'too old to retry in a retained session'
      )
      expect(
        WorkerStartParams.safeParse({ ...params, agent: 'codex' }).success ||
          WorkerStartParams.safeParse({ ...params, terminal: 'term_worker' }).success ||
          WorkerStartParams.safeParse({ ...params, retryOf: undefined }).success
      ).toBe(false)
    } finally {
      db.close()
    }
  })
})
