import { mkdtempSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  createOrcaSessionId,
  type OrcaSessionId
} from '../../../../../../../shared/agent-session/identity/orca-session-address'
import type { WorkerTerminalReleaseRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import type { StructuredWorkerIdentity } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { ProviderDetachedJobs } from '../../../../../../provider-process/provider-detached-jobs'
import { stopStructuredWorkerForRelease } from './structured-worker-release-stop'

const BOT_CHAT = createOrcaSessionId(randomUUID)

const mocks = vi.hoisted(() => {
  const state: { close: ReturnType<typeof vi.fn>; identity: unknown; host: unknown } = {
    close: vi.fn(async () => ({ stopped: true, closeAttempted: true })),
    identity: null,
    host: null
  }
  return state
})

vi.mock(
  '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    requireRunningStructuredWorker: (identity: { sessionId: string }) => ({
      sessionId: identity.sessionId,
      lineage: [identity.sessionId]
    }),
    resolveStructuredWorkerIdentity: () => mocks.identity,
    structuredWorkerSession: (identity: { sessionId: string }) => ({
      kind: 'here',
      sessionId: identity.sessionId,
      lineage: [identity.sessionId]
    })
  })
)
vi.mock(
  '../../structured-workers/orchestration-structured-worker-lifecycle',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    stopStructuredWorker: mocks.close
  })
)
vi.mock('../../../../../../bots/chats/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) => (sessionId === BOT_CHAT ? {} : null)
}))
vi.mock(
  '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({ getStructuredAgentSessionHost: () => mocks.host })
)
vi.mock('../../../../../session-tabs/chat/background-chat-tab-publication', () => ({
  publishChatTabInBackground: vi.fn(async () => {})
}))

describe('releasing a bot chat worker sleeps the workspace made for it', () => {
  let directory: string
  let db: OrchestrationDb
  let runId: string
  let sleepWorkspaces: ReturnType<typeof vi.fn>
  let forgetMail: ReturnType<typeof vi.fn>
  let runtime: WorkerTerminalReleaseRuntime
  // What the workspace holds besides the worker's own chat, and how its session lane finds the chat.
  let tabs: { type: string; sessionId?: string }[]
  let snapshot: Record<string, unknown>
  let savedTabs: { contentType: string; entityId: string }[]
  let pendingChats: string[]
  let conversations: { sessionId: string; location: { workspaceId: string } }[]
  let laneWork: { sessionId: string | null; state: 'idle' | 'busy' | 'unknown' }
  let laneProvesStop: boolean
  let laneOthers: [string, typeof laneWork][]
  let detachedJobs: ProviderDetachedJobs
  let autoReleaseAtSleep: (string | null)[]
  let lastDispatch = ''

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-chat-worker-sleep-'))
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    runId = db.runs.createRun({
      objective: 'sleep',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    mocks.close.mockClear()
    tabs = [{ type: 'agent-session', sessionId: 'worker-chat' }]
    snapshot = { publicationEpoch: 'epoch-1' }
    savedTabs = [{ contentType: 'agent-session', entityId: 'worker-chat' }]
    pendingChats = []
    conversations = []
    laneWork = { sessionId: 'worker-chat', state: 'idle' }
    laneProvesStop = true
    laneOthers = []
    autoReleaseAtSleep = []
    detachedJobs = 'none'
    mocks.host = {
      tabs: { isSessionTabVisible: () => true },
      deps: {
        store: {
          listConversations: () => conversations,
          getRecord: () => ({
            location: { executionHostId: 'local' },
            lease: { ownerProcess: { pid: 4242 } }
          })
        },
        readDetachedJobs: async () => detachedJobs
      },
      sleepWorkspace: { pendingChats: () => pendingChats }
    }
    // Stands in for Sleep: each chat's stop asks `admit` in its session lane first.
    sleepWorkspaces = vi.fn(
      async (
        request: { targets: { worktreeId: string }[] },
        admit?: (sessionId: string, work: typeof laneWork) => boolean
      ) => {
        autoReleaseAtSleep.push(
          db.workerTerminals.getWorkerTerminalResourceByOwner(lastDispatch)?.auto_release_at ?? null
        )
        const others = laneOthers.map(([id, work]) => !admit || admit(id, work))
        const stopped =
          (!admit || admit('worker-chat', laneWork)) && laneProvesStop && others.every(Boolean)
        return [
          {
            worktreeId: request.targets[0].worktreeId,
            chatFailed: !stopped,
            receipts: [
              { executionHostId: 'local', stoppedSessionIds: stopped ? ['worker-chat'] : [] }
            ]
          }
        ]
      }
    )
    forgetMail = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the release reads only these members.
    runtime = {
      parts: {
        bots: { records: { list: () => [] } },
        mail: { forgetStructuredSessionMail: forgetMail, notifyMessageArrived: vi.fn() },
        workers: { isWorkerAgentInTurn: () => false },
        tabs: { listMobileSessionTabs: async () => ({ ...snapshot, tabs }) },
        workspaces: { savedTabsForWorktree: () => savedTabs, sleepWorkspaces }
      }
    } as unknown as WorkerTerminalReleaseRuntime
  })
  afterEach(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  function startWorker(args: {
    from: OrcaSessionId
    worktreeId: string
    createdIt: boolean
    followUpOf?: string
  }) {
    const task = db.tasks.createTask({ runId, spec: 'chat worker' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: args.from },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      ...(args.followUpOf ? { followUpOf: args.followUpOf } : {})
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: `swk_${dispatch.id}`,
      paneKey: `chat_${dispatch.id}`,
      processIncarnation: `structured:${dispatch.id}`,
      worktreeId: args.worktreeId,
      setupState: 'not_applicable',
      effects: args.createdIt
        ? [{ kind: 'worktree', id: args.worktreeId, action: 'created_child' }]
        : [],
      terminalOwnership: 'created'
    })
    db.db.prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`).run(dispatch.id)
    db.db
      .prepare(
        `UPDATE worker_terminal_resources SET release_state = 'releasing' WHERE owner_dispatch_id = ?`
      )
      .run(dispatch.id)
    lastDispatch = dispatch.id
    return dispatch.id
  }

  function armAutoRelease(dispatchId: string) {
    db.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET auto_release_at = datetime('now'), auto_release_dispatch_id = owner_dispatch_id
          WHERE owner_dispatch_id = ?`
      )
      .run(dispatchId)
    return dispatchId
  }

  async function release(dispatchId: string) {
    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
    const structured: StructuredWorkerIdentity = {
      handle: resource.terminal_handle,
      sessionId: 'worker-chat',
      agent: 'claude',
      paneKey: resource.pane_key ?? '',
      processIncarnation: resource.process_incarnation ?? '',
      worktreeId: resource.worktree_id ?? '',
      hostScope: { kind: 'local', hostId: 'local' }
    }
    const receipt = await stopStructuredWorkerForRelease({
      structured,
      dispatchId,
      resource,
      runtime,
      db,
      archiveSource: null,
      archiveStatus: null
    })
    return { receipt, row: db.workerTerminals.getWorkerTerminalResource(resource.id)! }
  }

  it('sleeps instead of closing, settles the release, and drops the parked mail', async () => {
    const { receipt, row } = await release(
      startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    )
    expect(receipt.state).toBe('released')
    expect(row.release_state).toBe('released')
    expect(forgetMail).toHaveBeenCalledWith('worker-chat')
  })

  it('judges an automatic release where Sleep stops the chat, and sleeps a resting one', async () => {
    const { receipt } = await release(
      armAutoRelease(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
    )
    // Still armed when Sleep starts: only the chat's own lane may spend the admission.
    expect(autoReleaseAtSleep[0]).not.toBeNull()
    expect(receipt.state).toBe('released')
    expect(mocks.close).not.toHaveBeenCalled()
  })

  it('keeps the chat when a turn began before Sleep reached it, and never closes it', async () => {
    laneWork = { sessionId: 'worker-chat', state: 'busy' }
    const { receipt, row } = await release(
      armAutoRelease(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
    )
    expect(receipt.state).toBe('retained')
    expect(row.release_state).toBe('not_requested')
    expect(mocks.close).not.toHaveBeenCalled()
  })

  it('waits, and asks again, while a job the worker left behind runs; an asked-for release does not', async () => {
    detachedJobs = 'running'
    const held = await release(
      armAutoRelease(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
    )
    expect(held.receipt.state).toBe('retained')
    expect(held.row.release_state).toBe('not_requested')
    expect(held.row.auto_release_at).not.toBeNull()
    expect(sleepWorkspaces).not.toHaveBeenCalled()

    const asked = await release(
      startWorker({ from: BOT_CHAT, worktreeId: 'wt-asked', createdIt: true })
    )
    expect(asked.receipt.state).toBe('released')
  })

  it('keeps the chat when a later chat of the same worker is working', async () => {
    laneOthers = [['worker-chat-after-clear', { sessionId: null, state: 'busy' }]]
    const { receipt, row } = await release(
      armAutoRelease(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
    )
    expect(receipt.state).toBe('retained')
    expect(row.release_state).toBe('not_requested')
    expect(mocks.close).not.toHaveBeenCalled()
  })

  it('does not close an admitted chat a second time when Sleep cannot prove the stop', async () => {
    laneProvesStop = false
    const { receipt } = await release(
      armAutoRelease(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
    )
    expect(receipt.state).toBe('release_unknown')
    expect(mocks.close).not.toHaveBeenCalled()
  })

  it('neither closes nor settles the release when Sleep could not run at all', async () => {
    sleepWorkspaces.mockRejectedValueOnce(new Error('chunk_load_failed'))
    const dispatchId = startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    await expect(release(dispatchId)).rejects.toThrow('chunk_load_failed')
    expect(mocks.close).not.toHaveBeenCalled()
    expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
      'releasing'
    )
  })
})
