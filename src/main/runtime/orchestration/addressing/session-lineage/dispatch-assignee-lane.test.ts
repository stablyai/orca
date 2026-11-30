import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { refuse } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { hostTestOperationId } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createOrchestrationRpcHarness } from '../../../rpc/methods/orchestration/rpc-test-harness'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchTaskToWorker } from '../../coordinator/dispatch/coordinator-task-dispatch'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { writeInDispatchAssigneeLane } from './dispatch-assignee-lane'
import { workerStartTerminalBinding } from '../../../rpc/methods/orchestration/worker/start/worker-start-terminal-binding'
import { CHAT_WORKER_AUTHORITY } from '../../../rpc/methods/orchestration/chat-assignee-admission'

const SESSION = testOrcaSessionId('4c1f7a2e-9b3d-4e58-a6c0-2d8e5f1b7a93')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const WORKER_HANDLE = mintStructuredWorkerHandle()
const harness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  harness.cleanup()
  vi.restoreAllMocks()
})

async function heldChat(options: Parameters<typeof createQueuedMessageTestRig>[0] = {}) {
  const state = harness.setup()
  const current = await createQueuedMessageTestRig({ sessionId: SESSION, ...options })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(SESSION, true)
  return { ...state, rig: current }
}

/** Each way a Dispatch takes custody of a chat; resolves to the Dispatch id it wrote. */
type CustodyPath = {
  name: string
  assigneeHandle: string
  take: (state: Awaited<ReturnType<typeof heldChat>>) => Promise<string>
}

const PATHS: CustodyPath[] = [
  {
    name: 'orchestration.dispatch to the chat',
    assigneeHandle: ADDRESS,
    take: async ({ db, ctx }) => {
      const task = db.createTask({ spec: 'review a file' })
      await harness.call('orchestration.dispatch', { task: task.id, to: ADDRESS }, ctx)
      return dispatchOf(db, ADDRESS)
    }
  },
  {
    name: 'the coordinator loop to its structured worker',
    assigneeHandle: WORKER_HANDLE,
    take: async ({ db }) => {
      const task = db.createTask({ spec: 'review a file' })
      await dispatchTaskToWorker({
        db,
        runtime: {
          sendTerminalAgentPrompt: async () => ({}),
          listTerminals: async () => ({ terminals: [] }),
          createTerminal: async () => ({ handle: WORKER_HANDLE, worktreeId: 'wt' }),
          waitForTerminal: async (handle) => ({ handle, condition: 'tui-idle' }),
          probeWorktreeDrift: async () => null,
          getOrchestrationDispatchAuthority: () => ({
            paneKey: mintStructuredWorkerPaneKey(SESSION),
            processIncarnation: structuredWorkerProcessIncarnation(SESSION),
            launchTokenHash: null
          })
        },
        task,
        targetHandle: WORKER_HANDLE,
        baseDrift: null,
        coordinatorHandle: 'term_coord',
        worktree: undefined,
        onLog: () => {},
        onCircuitBroken: () => {},
        nestedWorkerMaxDepth: 3
      })
      return dispatchOf(db, WORKER_HANDLE)
    }
  },
  {
    name: 'worker-start adopting the chat',
    assigneeHandle: ADDRESS,
    take: async ({ db, runtime }) => {
      const task = db.createTask({ spec: 'review a file' })
      const { dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 3,
        taskId: task.id,
        startOptions: {}
      })
      // The hand-over's own binding of an adopted chat.
      await workerStartTerminalBinding({
        runtime,
        db,
        handle: ADDRESS,
        authority: CHAT_WORKER_AUTHORITY,
        external: true,
        retained: undefined,
        binding: {
          dispatchId: dispatch.id,
          worktreeId: 'repo_1::/tmp/wt',
          effects: [],
          setupState: 'not_applicable'
        }
      }).bindInLane(Infinity)
      return dispatch.id
    }
  }
]

function dispatchOf(db: OrchestrationDb, handle: string): string {
  const dispatch = db.findActiveDispatchForAssignee(handle)
  if (!dispatch) {
    throw new Error(`expected a Dispatch to ${handle}`)
  }
  return dispatch.id
}

/** A bot-model style pick: refused once the chat is a Dispatch's worker. */
function guardedPick(
  current: QueuedMessageTestRig,
  db: OrchestrationDb,
  path: CustodyPath,
  value: string
) {
  const fields = { key: 'model', value }
  return current.host.setOption(QUEUED_RIG_CALLER, {
    envelope: current.envelope(fields, 'agentSession.setOption', hostTestOperationId()),
    ...fields,
    admit: () =>
      db.findActiveDispatchForAssignee(path.assigneeHandle)
        ? refuse(
            'agent_session_operation_invalid',
            { reason: 'optionRejected' },
            'It is a Dispatch’s worker now.'
          )
        : null
  })
}

describe('Dispatch custody of a chat this host runs', () => {
  it.each(PATHS)('$name waits for a pick admitted before it to commit', async (path) => {
    const state = await heldChat()
    const { rig: current, db } = state
    const update = current.store.updateRecord.bind(current.store)
    let commit: (() => void) | undefined
    // Hold the pick's own commit after its admission passed.
    vi.spyOn(current.store, 'updateRecord').mockImplementation(async (...args) => {
      if (args[1].kind === 'pick-option' && !commit) {
        await new Promise<void>((resolve) => (commit = resolve))
      }
      return update(...args)
    })
    const picked = guardedPick(current, db, path, 'gpt-picked-first')
    await vi.waitFor(() => expect(commit).toBeDefined())
    const queued = vi.spyOn(current.host, 'serialize')
    const taken = path.take(state)
    await vi.waitFor(() => expect(queued).toHaveBeenCalledWith(SESSION, expect.any(Function)))
    expect(db.findActiveDispatchForAssignee(path.assigneeHandle)).toBeUndefined()
    commit?.()
    expect((await picked).ok).toBe(true)
    const dispatchId = await taken
    expect(db.getDispatchContextById(dispatchId)?.assignee_orca_session_id).toBe(SESSION)
    expect(current.store.getRecord(SESSION)?.options?.model).toBe('gpt-picked-first')
  })

  it.each(PATHS)(
    '$name queued in the lane first makes a later pick refuse untouched',
    async (path) => {
      const state = await heldChat()
      const { rig: current, db } = state
      const before = current.store.getRecord(SESSION)?.options
      let release: (() => void) | undefined
      const held = current.host.serialize(
        SESSION,
        () => new Promise<void>((resolve) => (release = resolve))
      )
      await vi.waitFor(() => expect(release).toBeDefined())
      const queued = vi.spyOn(current.host, 'serialize')
      const taken = path.take(state)
      await vi.waitFor(() => expect(queued).toHaveBeenCalledWith(SESSION, expect.any(Function)))
      const picked = guardedPick(current, db, path, 'gpt-picked-late')
      release?.()
      await held
      const dispatchId = await taken
      const result = await picked
      expect(result.ok).toBe(false)
      expect(db.getDispatchContextById(dispatchId)?.assignee_orca_session_id).toBe(SESSION)
      expect(current.store.getRecord(SESSION)?.options).toEqual(before)
    }
  )

  it('refuses at the deadline without writing later, and the lane frees for others', async () => {
    const { rig: current, db } = await heldChat()
    let release: (() => void) | undefined
    const held = current.host.serialize(
      SESSION,
      () => new Promise<void>((resolve) => (release = resolve))
    )
    await vi.waitFor(() => expect(release).toBeDefined())
    const write = vi.fn(() => 'written')
    await expect(
      writeInDispatchAssigneeLane({ handle: ADDRESS, processIncarnation: null }, 0, write)
    ).rejects.toMatchObject({ code: 'dispatch_preamble_undelivered' })
    release?.()
    await held
    await current.host.serialize(SESSION, async () => undefined)
    expect(write).not.toHaveBeenCalled()
    expect(db.findActiveDispatchForAssignee(ADDRESS)).toBeUndefined()
  })

  it('takes a chat whose provider never answers its turn promptly, its task queued as a card', async () => {
    const { rig: current, db, ctx } = await heldChat()
    // The provider admits the turn and then says nothing.
    await current.workingSend()
    const task = db.createTask({ spec: 'review a file' })
    // Within the test's timeout, well inside the lane's own 60s bound.
    await expect(
      harness.call('orchestration.dispatch', { task: task.id, to: ADDRESS, inject: true }, ctx)
    ).resolves.toMatchObject({ injected: true })
    const dispatchId = dispatchOf(db, ADDRESS)
    expect(db.getDispatchContextById(dispatchId)?.assignee_orca_session_id).toBe(SESSION)
    expect(current.cancelTurn).not.toHaveBeenCalled()
  })

  it('adopts a chat whose agent start never answers without hanging the worker start', async () => {
    const state = await heldChat({ starting: true })
    const current = state.rig
    // A send claims the start; its startup is awaited outside the lane.
    current.send('work on this')
    await vi.waitFor(() =>
      expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe(
        'starting'
      )
    )
    await expect(PATHS[2].take(state)).resolves.toMatch(/^ctx_/)
  })

  it('lands a pick on a chat mid-turn as its next turn’s options, leaving the turn and agent alone', async () => {
    const { rig: current, db } = await heldChat()
    await current.workingSend()
    const starts = current.starts.mock.calls.length
    const dispatches = current.dispatch.mock.calls.length
    const picked = await guardedPick(current, db, PATHS[0], 'gpt-next-turn')
    expect(picked.ok).toBe(true)
    expect(current.cancelTurn).not.toHaveBeenCalled()
    expect(current.closeSession).not.toHaveBeenCalled()
    expect(current.starts.mock.calls.length).toBe(starts)
    expect(current.dispatch.mock.calls.length).toBe(dispatches)
    current.send('and then this', 'queue-if-active')
    // The running turn ends; the queued send is the next dispatch.
    await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'first')
    await vi.waitFor(() =>
      expect(current.dispatch.mock.calls.at(-1)?.[0].executionOptions?.model).toBe('gpt-next-turn')
    )
  })
})
