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
import {
  answerStructuredReleaseRejection,
  stopStructuredWorkerForRelease
} from './structured-worker-release-stop'
import { TRANSIENT_WORKER_RELEASE_RECOVERY } from './worker-release-close-error'
import { reopenWorkerChat } from '../follow-up/worker-follow-up-placement'
import { completeWorkerTerminalRelease } from './worker-release-completion'
import { reconcileRequestedWorkerTerminalReleases } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-reconciliation'

const BOT_CHAT = createOrcaSessionId(randomUUID)
const USER_CHAT = createOrcaSessionId(randomUUID)

const mocks = vi.hoisted(() => {
  const state: {
    close: ReturnType<typeof vi.fn>
    identity: unknown
    host: unknown
    // What completion's observation of the chat reports, once `observed` settles.
    observation: 'live' | 'exited'
    observed: Promise<unknown>
    observations: number
  } = {
    close: vi.fn(async () => ({ stopped: true, closeAttempted: true })),
    identity: null,
    host: null,
    observation: 'live',
    observed: Promise.resolve(),
    observations: 0
  }
  return state
})

// Real completion around the stop: only the chat's observation, lease and output reference stand in.
vi.mock('../observation/worker-observation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  inspectWorkerTerminal: async (_runtime: unknown, db: OrchestrationDb, dispatchId: string) => {
    mocks.observations += 1
    await mocks.observed
    const terminalHandle = db.getWorkerDispatch(dispatchId)?.agent_terminal_handle ?? null
    return { terminal: null, exact: true, status: mocks.observation, terminalHandle }
  }
}))
vi.mock('./worker-terminal-release-lease', () => ({ workerTerminalLeaseIsCurrent: () => true }))
vi.mock('./worker-release-archive-capture', () => ({
  captureWorkerReleaseArchive: () => ({
    captured: { kind: 'structured_journal', status: 'captured', content: {} }
  })
}))
vi.mock(
  '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-session-forgotten',
  () => ({ structuredWorkerSessionForgotten: async () => false })
)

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
vi.mock('../../../../../../bots/bot-session-tabs', () => ({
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
  let autoReleaseAtSleep: (string | null)[]
  let lastDispatch = ''

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-chat-worker-sleep-'))
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    runId = db.createRun({
      objective: 'sleep',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    mocks.close.mockClear()
    mocks.identity = null
    mocks.observation = 'live'
    mocks.observed = Promise.resolve()
    mocks.observations = 0
    tabs = [{ type: 'agent-session', sessionId: 'worker-chat' }]
    snapshot = { publicationEpoch: 'epoch-1' }
    savedTabs = [{ contentType: 'agent-session', entityId: 'worker-chat' }]
    pendingChats = []
    conversations = []
    laneWork = { sessionId: 'worker-chat', state: 'idle' }
    laneProvesStop = true
    laneOthers = []
    autoReleaseAtSleep = []
    mocks.host = {
      isSessionTabVisible: () => true,
      deps: { store: { listConversations: () => conversations, getRecord: () => ({}) } },
      sleepWorkspace: { pendingChats: () => pendingChats }
    }
    // Stands in for Sleep: each chat's stop asks `admit` in its session lane first.
    sleepWorkspaces = vi.fn(
      async (
        request: { targets: { worktreeId: string }[] },
        admit?: (sessionId: string, work: typeof laneWork) => boolean
      ) => {
        autoReleaseAtSleep.push(
          db.getWorkerTerminalResourceByOwner(lastDispatch)?.auto_release_at ?? null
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
      bots: { list: () => [] },
      sleepWorkspaces,
      forgetStructuredSessionMail: forgetMail,
      notifyMessageArrived: vi.fn(),
      ensureStructuredAgentSessionHost: async () => {},
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      isWorkerAgentInTurn: () => false,
      listMobileSessionTabs: async () => ({ ...snapshot, tabs }),
      savedTabsForWorktree: () => savedTabs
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
    const task = db.createTask({ runId, spec: 'chat worker' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: args.from },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      ...(args.followUpOf ? { followUpOf: args.followUpOf } : {})
    })
    db.prepareStartingWorkerAuthority({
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

  async function release(dispatchId: string, { asCompletion = false } = {}) {
    const resource = db.getWorkerTerminalResourceByOwner(dispatchId)!
    const structured: StructuredWorkerIdentity = {
      handle: resource.terminal_handle,
      sessionId: 'worker-chat',
      agent: 'claude',
      paneKey: resource.pane_key ?? '',
      processIncarnation: resource.process_incarnation ?? '',
      worktreeId: resource.worktree_id ?? '',
      hostScope: { kind: 'local', hostId: 'local' }
    }
    // Admitted before any keep-open, at revision 0.
    const stop = { structured, dispatchId, resource, runtime, db, admittedAttempt: 0 }
    const lane = { admitted: false }
    const stopping = stopStructuredWorkerForRelease({
      ...stop,
      lane,
      archiveSource: null,
      archiveStatus: null
    })
    // Completion answers a rejection outside its PTY catch, this way.
    const receipt = await (asCompletion
      ? stopping.catch((error: unknown) =>
          answerStructuredReleaseRejection({ ...stop, lane, error })
        )
      : stopping)
    return { receipt, row: db.getWorkerTerminalResource(resource.id)! }
  }

  /** Keep open, Allow Auto-Close and the timer's claim, through their real writers: a newer automatic request. */
  function claimNewerRequest(dispatchId: string) {
    const paneKey = `chat_${dispatchId}`
    // The worker finished, as the timer's claim requires.
    db.db
      .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
      .run(dispatchId)
    expect(db.keepWorkerTerminalOpen(paneKey)).toBe(1)
    expect(db.allowWorkerTerminalAutoClose(paneKey, () => 0)).toBe(1)
    expect(db.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)
    return db.getWorkerTerminalResourceByOwner(dispatchId)!
  }

  /** Sleep reaches the lane only after a newer request became durable, then `finish`es. */
  function sleepAfterNewerRequest(
    dispatchId: string,
    finish: (admit: ((sessionId: string, work: typeof laneWork) => boolean) | undefined) => boolean
  ) {
    const seen: { newer?: ReturnType<typeof claimNewerRequest> } = {}
    sleepWorkspaces.mockImplementationOnce(async (_request, admit) => {
      seen.newer = claimNewerRequest(dispatchId)
      const stopped = finish(admit)
      return [{ worktreeId: 'wt-made', chatFailed: !stopped, receipts: [] }]
    })
    return seen
  }

  const superseded = (dispatchId: string) =>
    `A newer release replaced this one and is pending. Inspect with: orca orchestration worker-show --dispatch ${dispatchId} --json`

  it.each(['busy', 'unknown'] as const)(
    'never defers, or restarts, a newer automatic request from a stale lane admission (%s)',
    async (state) => {
      const dispatchId = armAutoRelease(
        startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
      )
      const seen = sleepAfterNewerRequest(dispatchId, (admit) =>
        Boolean(admit?.('worker-chat', { sessionId: 'worker-chat', state }))
      )

      const { receipt, row } = await release(dispatchId)

      expect(receipt).toMatchObject({
        state: 'release_pending',
        processAction: 'none',
        recovery: superseded(dispatchId)
      })
      expect(row).toEqual(seen.newer)
      expect(mocks.close).not.toHaveBeenCalled()
    }
  )

  it.each(['chunk_load_failed', 'Terminal endpoint not connected', 'terminal not found'])(
    'answers a stop rejected after a newer request became durable without touching it (%s)',
    async (message) => {
      const dispatchId = armAutoRelease(
        startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
      )
      const seen = sleepAfterNewerRequest(dispatchId, () => {
        throw new Error(message)
      })

      const { receipt, row } = await release(dispatchId, { asCompletion: true })

      expect(receipt).toMatchObject({
        state: 'release_pending',
        processAction: 'none',
        recovery: superseded(dispatchId)
      })
      // Field for field: still requested at the newer revision, with no error and no settle.
      expect(row).toEqual(seen.newer)
    }
  )

  it.each([
    ['Terminal endpoint not connected', 'release_pending', 'releasing'],
    ['chunk_load_failed', 'release_unknown', 'unknown'],
    // An absent target after a rejected stop proves no exit: never settled.
    ['terminal not found', 'release_unknown', 'unknown']
  ] as const)(
    'answers its own rejected stop from its own row, and never settles it (%s)',
    async (message, state, releaseState) => {
      sleepWorkspaces.mockRejectedValueOnce(new Error(message))

      const { receipt, row } = await release(
        startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }),
        { asCompletion: true }
      )

      expect(receipt).toMatchObject({ state, processAction: 'none', lastError: message })
      if (state === 'release_pending') {
        expect(receipt.recovery).toBe(TRANSIENT_WORKER_RELEASE_RECOVERY)
      }
      expect(row.release_state).toBe(releaseState)
    }
  )

  it('reports a same-revision request made after its own lane deferred as pending, not superseded', async () => {
    const dispatchId = armAutoRelease(
      startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    )
    sleepWorkspaces.mockImplementationOnce(async (_request, admit) => {
      expect(admit?.('worker-chat', { sessionId: 'worker-chat', state: 'busy' })).toBe(false)
      // The coordinator releases the deferred worker: no keep-open, so the revision stays.
      db.db
        .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
        .run(dispatchId)
      expect(db.requestWorkerTerminalRelease(dispatchId).disposition).toBe('requested')
      return [{ worktreeId: 'wt-made', chatFailed: true, receipts: [] }]
    })

    const { receipt, row } = await release(dispatchId)

    expect(receipt).toMatchObject({
      state: 'release_pending',
      processAction: 'none',
      recovery: `This release request is still pending; recovery retries it after the next terminal inventory. Inspect with: orca orchestration worker-show --dispatch ${dispatchId} --json`
    })
    expect(row.release_state).toBe('requested')
  })

  it('reports a close only once its own lane admitted it', async () => {
    const dispatchId = armAutoRelease(
      startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    )
    sleepWorkspaces.mockImplementationOnce(async (_request, admit) => {
      expect(admit?.('worker-chat', { sessionId: 'worker-chat', state: 'idle' })).toBe(true)
      throw new Error('chunk_load_failed')
    })

    const { receipt, row } = await release(dispatchId, { asCompletion: true })

    expect(receipt).toMatchObject({
      state: 'release_unknown',
      processAction: 'closed_agent_terminal'
    })
    expect(row.release_state).toBe('unknown')
  })

  /** A finished chat worker the timer claimed: an automatic request at revision 0, as completion finds it. */
  function claimedWorker() {
    const dispatchId = startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    db.db
      .prepare(
        `UPDATE worker_terminal_resources SET release_state = 'not_requested',
           auto_release_at = datetime('now', '-1 minute'), auto_release_dispatch_id = owner_dispatch_id
         WHERE owner_dispatch_id = ?`
      )
      .run(dispatchId)
    db.db
      .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
      .run(dispatchId)
    expect(db.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)
    const resource = db.getWorkerTerminalResourceByOwner(dispatchId)!
    mocks.identity = {
      handle: resource.terminal_handle,
      sessionId: 'worker-chat',
      agent: 'claude',
      paneKey: resource.pane_key,
      processIncarnation: resource.process_incarnation,
      worktreeId: resource.worktree_id,
      hostScope: { kind: 'local', hostId: 'local' }
    }
    return { dispatchId, resource }
  }

  it.each([
    ['chunk_load_failed', 'live'],
    ['Terminal endpoint not connected', 'live'],
    // Synthetic: an already-gone rejection after an exited observation, which a PTY close would settle.
    ['terminal not found', 'exited']
  ] as const)(
    'through recovery, leaves a newer request its stale stop saw rejected (%s, %s) to the rerun, which closes once',
    async (message, observation) => {
      const { dispatchId } = claimedWorker()
      mocks.observation = observation
      let rejectSleep = (_error: Error) => {}
      sleepWorkspaces.mockImplementationOnce(
        () => new Promise((_resolve, reject) => (rejectSleep = reject))
      )
      const pass = reconcileRequestedWorkerTerminalReleases(runtime)
      // A's Sleep is held in the lane while Keep open, Allow Auto-Close and the timer make B durable.
      await vi.waitFor(() => expect(sleepWorkspaces).toHaveBeenCalledTimes(1))
      const newer = claimNewerRequest(dispatchId)
      // Keep open dropped A's output record; B has none of its own until it captures.
      expect(db.getWorkerTerminalArchive(dispatchId)).toBeUndefined()
      // The claim asks for a rerun while A's pass still owns reconciliation: the same pass answers.
      expect(reconcileRequestedWorkerTerminalReleases(runtime)).toBe(pass)
      let observeB = () => {}
      mocks.observed = new Promise<void>((resolve) => (observeB = resolve))

      rejectSleep(new Error(message))

      // The rerun reached B and holds it: before it acts, B is field for field what the claim wrote,
      // count and timestamp included (no error, no settle, no debit), with no archive written for it.
      await vi.waitFor(() => expect(mocks.observations).toBe(2))
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)).toEqual(newer)
      expect(db.getWorkerTerminalArchive(dispatchId)).toBeUndefined()
      observeB()
      await expect(pass).resolves.toEqual({
        attempted: 2,
        released: 1,
        pending: 1,
        unknown: 0,
        retained: 0
      })
      // Exactly one close for B: its own Sleep, after A's.
      expect(sleepWorkspaces).toHaveBeenCalledTimes(2)
      expect(mocks.close).not.toHaveBeenCalled()
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('released')
      expect(db.getWorkerTerminalArchive(dispatchId)).toBeDefined()
    }
  )

  it.each([
    ['Terminal endpoint not connected', 'live', 'pending', 'releasing'],
    ['chunk_load_failed', 'live', 'unknown', 'unknown'],
    ['terminal not found', 'exited', 'unknown', 'unknown']
  ] as const)(
    'through recovery, answers its own rejected stop (%s, %s) and never settles it',
    async (message, observation, outcome, releaseState) => {
      const { dispatchId } = claimedWorker()
      mocks.observation = observation
      sleepWorkspaces.mockRejectedValueOnce(new Error(message))

      await expect(reconcileRequestedWorkerTerminalReleases(runtime)).resolves.toMatchObject({
        attempted: 1,
        released: 0,
        [outcome]: 1
      })
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(releaseState)
    }
  )

  it.each([true, false])(
    'lets an explicit release that joined a held automatic one cut a busy chat (joined: %s)',
    async (joined) => {
      const { dispatchId, resource } = claimedWorker()
      laneWork = { sessionId: 'worker-chat', state: 'busy' }
      let observe = () => {}
      mocks.observed = new Promise<void>((resolve) => (observe = resolve))
      const automatic = completeWorkerTerminalRelease({
        runtime,
        db,
        dispatchId,
        resource,
        admittedAttempt: 0,
        mode: 'recovery'
      })
      // Held before its commit, an authorized explicit release joins it at the same revision.
      const requested = joined ? db.requestWorkerTerminalRelease(dispatchId) : undefined
      const explicit =
        requested?.disposition === 'requested'
          ? completeWorkerTerminalRelease({
              runtime,
              db,
              dispatchId,
              resource: requested.resource,
              admittedAttempt: requested.attempt
            })
          : undefined
      observe()

      if (explicit) {
        // The explicit request cleared the deadline, so the lane admits the close despite the turn.
        await expect(automatic).resolves.toMatchObject({
          state: 'released',
          processAction: 'closed_agent_terminal'
        })
        // One close, reported once: a joined call never reports the transition as its own.
        await expect(explicit).resolves.toMatchObject({
          state: 'already_released',
          processAction: 'none'
        })
      } else {
        // The automatic one alone defers to the busy chat: no close is attempted or reported.
        const receipt = await automatic
        expect(receipt).toMatchObject({ dispatchId, state: 'retained', processAction: 'none' })
        expect(receipt.reason).toBeUndefined()
        expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('not_requested')
      }
      expect(sleepWorkspaces).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    ['returned', 'closed_agent_terminal'],
    ['rejected', 'none']
  ] as const)(
    'reports an explicit stop that was not proven (%s) with only the close the helper reported',
    async (failure, processAction) => {
      startWorker({ from: BOT_CHAT, worktreeId: 'wt-shared', createdIt: true })
      const second = startWorker({ from: BOT_CHAT, worktreeId: 'wt-shared', createdIt: false })
      if (failure === 'returned') {
        mocks.close.mockResolvedValueOnce({ stopped: false, closeAttempted: true })
      } else {
        mocks.close.mockRejectedValueOnce(new Error('chunk_load_failed'))
      }

      const { receipt, row } = await release(second, { asCompletion: true })

      expect(receipt).toMatchObject({ state: 'release_unknown', processAction })
      expect(row.release_state).toBe('unknown')
    }
  )

  it('sleeps instead of closing, settles the release, and drops the parked mail', async () => {
    const { receipt, row } = await release(
      startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    )
    expect(sleepWorkspaces).toHaveBeenCalledWith(
      {
        targets: [
          { worktreeId: 'wt-made', terminalHost: { kind: 'self' }, chatHosts: [{ kind: 'self' }] }
        ],
        markChatsAsleep: true
      },
      undefined
    )
    expect(mocks.close).not.toHaveBeenCalled()
    expect(receipt.state).toBe('released')
    expect(row.release_state).toBe('released')
    expect(forgetMail).toHaveBeenCalledWith('worker-chat')
  })

  it('sleeps again after a follow-up of the same worker finishes', async () => {
    const first = startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    await release(first)
    const followUp = startWorker({
      from: BOT_CHAT,
      worktreeId: 'wt-made',
      createdIt: false,
      followUpOf: first
    })
    const { receipt } = await release(followUp)
    expect(sleepWorkspaces).toHaveBeenCalledTimes(2)
    expect(mocks.close).not.toHaveBeenCalled()
    expect(receipt.state).toBe('released')
  })

  it('closes as before when the workspace was not made for this worker alone', async () => {
    startWorker({ from: BOT_CHAT, worktreeId: 'wt-shared', createdIt: true })
    const second = startWorker({ from: BOT_CHAT, worktreeId: 'wt-shared', createdIt: false })
    const { receipt } = await release(second)
    expect(sleepWorkspaces).not.toHaveBeenCalled()
    expect(mocks.close).toHaveBeenCalledTimes(1)
    expect(receipt.state).toBe('released')
  })

  it('closes as before when a worker from a paired host also ran in the workspace', async () => {
    const own = startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments
           (dispatch_id, task_id, home_peer_fingerprint, runtime_epoch, worktree_id)
         VALUES ('ctx_remote', 'task_remote', 'peer', 'epoch', 'wt-made')`
      )
      .run()
    await release(own)
    expect(sleepWorkspaces).not.toHaveBeenCalled()
    expect(mocks.close).toHaveBeenCalledTimes(1)
  })

  describe.each([
    ['a chat the user opened', { type: 'agent-session', sessionId: 'user-chat' }],
    ['a terminal', { type: 'terminal' }],
    ['a browser tab', { type: 'browser' }],
    ['an open file', { type: 'file' }]
  ])('a workspace that also holds %s', (_kind, tab) => {
    it('closes as before', async () => {
      tabs.push(tab)
      await release(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
      expect(sleepWorkspaces).not.toHaveBeenCalled()
      expect(mocks.close).toHaveBeenCalledTimes(1)
    })
  })

  describe.each([
    ['a combined diff', { contentType: 'diff', entityId: 'combined-all' }],
    ['a workspace doc', { contentType: 'browser', entityId: 'doc-page' }]
  ])('a workspace whose window saved %s, which the live snapshot leaves out', (_kind, saved) => {
    it('closes as before', async () => {
      savedTabs.push(saved)
      await release(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
      expect(sleepWorkspaces).not.toHaveBeenCalled()
      expect(mocks.close).toHaveBeenCalledTimes(1)
    })
  })

  describe.each([
    ['not yet published', { publicationEpoch: 'none' }],
    ['missing browser pages after a restart', { clientHostedPagesUnreconciled: true }],
    ['unable to read its chats', { agentSessionsUnverifiable: true }]
  ])('a tab snapshot %s', (_kind, flags) => {
    it('closes as before', async () => {
      Object.assign(snapshot, flags)
      tabs = []
      await release(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
      expect(sleepWorkspaces).not.toHaveBeenCalled()
      expect(mocks.close).toHaveBeenCalledTimes(1)
    })
  })

  it('closes as before when the tab snapshot cannot be read', async () => {
    runtime.listMobileSessionTabs = async () => {
      throw new Error('window unreachable')
    }
    const { receipt } = await release(
      startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    )
    expect(sleepWorkspaces).not.toHaveBeenCalled()
    expect(mocks.close).toHaveBeenCalledTimes(1)
    expect(receipt.state).toBe('released')
  })

  it('closes as before while another chat is still being created there', async () => {
    pendingChats = ['new-chat']
    await release(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
    expect(sleepWorkspaces).not.toHaveBeenCalled()
    expect(mocks.close).toHaveBeenCalledTimes(1)
  })

  it('closes as before when the workspace keeps another chat with no tab', async () => {
    conversations.push({ sessionId: 'hidden-chat', location: { workspaceId: 'wt-made' } })
    await release(startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true }))
    expect(sleepWorkspaces).not.toHaveBeenCalled()
    expect(mocks.close).toHaveBeenCalledTimes(1)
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

  it('closes as before for a worker a normal chat started', async () => {
    await release(startWorker({ from: USER_CHAT, worktreeId: 'wt-user', createdIt: true }))
    expect(sleepWorkspaces).not.toHaveBeenCalled()
    expect(mocks.close).toHaveBeenCalledTimes(1)
  })

  it('neither closes nor settles the release when Sleep could not run at all', async () => {
    sleepWorkspaces.mockRejectedValueOnce(new Error('chunk_load_failed'))
    const dispatchId = startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    await expect(release(dispatchId)).rejects.toThrow('chunk_load_failed')
    expect(mocks.close).not.toHaveBeenCalled()
    expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('releasing')
  })

  it('falls back to closing when Sleep does not prove the chat stopped', async () => {
    sleepWorkspaces.mockResolvedValueOnce([
      { worktreeId: 'wt-made', chatFailed: true, receipts: [] }
    ])
    const { receipt } = await release(
      startWorker({ from: BOT_CHAT, worktreeId: 'wt-made', createdIt: true })
    )
    expect(mocks.close).toHaveBeenCalledTimes(1)
    expect(receipt.state).toBe('released')
  })
})

describe('reopening a released worker chat', () => {
  function hostWith(visible: boolean, sleptAt: number | undefined) {
    mocks.identity = {
      handle: 'swk_1',
      sessionId: 'worker-chat',
      paneKey: 'chat_1',
      processIncarnation: 'structured:1',
      hostScope: { kind: 'local', hostId: 'local' }
    }
    mocks.host = {
      isSessionTabVisible: () => visible,
      deps: { store: { getRecord: () => ({ sleptAt }) } }
    }
  }
  const runtime: Parameters<typeof reopenWorkerChat>[0] = {
    ensureStructuredAgentSessionHost: async () => {},
    publishStructuredAgentSessionTab: async () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the identity read that takes it is mocked.
  const db = {} as OrchestrationDb

  it("keeps custody Orca's when its release left the chat asleep", async () => {
    hostWith(true, Date.now())
    expect((await reopenWorkerChat(runtime, db, 'swk_1')).userOpened).toBe(false)
  })

  it('hands custody to the user once they woke the chat', async () => {
    hostWith(true, undefined)
    expect((await reopenWorkerChat(runtime, db, 'swk_1')).userOpened).toBe(true)
  })

  it('still reopens an old released chat whose tab was hidden', async () => {
    hostWith(false, undefined)
    const reopened = await reopenWorkerChat(runtime, db, 'swk_1')
    expect(reopened).toMatchObject({ chat: true, userOpened: false })
  })
})
