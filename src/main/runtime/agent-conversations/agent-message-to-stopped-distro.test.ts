import { afterEach, expect, it, vi } from 'vitest'
import { wslDistroHoldMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_LOCATION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type * as DistroCatalog from '../../wsl/discovery/distro-catalog'
import { resolveRunningWslDistros } from '../../wsl/discovery/wsl-running-distro-cache'
import { RpcDispatcher } from '../rpc/dispatcher'
import type { OrchestrationSessionCaller } from '../orchestration/addressing/orchestration-caller-identity'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { CHAT } from './agent-conversation-send-wait-turns.test-fixture'

const list = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []))
vi.mock('../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) => resolveRunningWslDistros(list, options)
}))

const ADDRESS = `orca_session_id:${CHAT}`
const REQUEST = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
const { platform } = process
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  vi.restoreAllMocks()
})

async function chatIn(distro: string) {
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    // The agent runs on the Windows side, in a folder of the distro.
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: `repo::\\\\wsl.localhost\\${distro}\\home\\dev\\repo`
    }
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(CHAT, true)
  const state = h.setup()
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  list.mockReset().mockResolvedValue([])
  Object.defineProperty(process, 'platform', { value: 'win32' })
  return { ...state, rig: current }
}

it('refuses an agent’s send to a stopped distro, and the same request goes through once it runs', async () => {
  const { runtime, rig: current } = await chatIn('agent-send')
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
  const send = () =>
    dispatcher.dispatch({
      id: 'rpc',
      authToken: 'test-token',
      method: 'agent.send',
      params: { id: ADDRESS, text: 'hello' },
      orchestrationRequestId: REQUEST,
      orchestrationCompatibilityEvidence: { agentSessionId: '22222222-2222-4222-8222-222222222222' }
    })

  expect(await send()).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('WSL distro agent-send, which is not running') }
  })
  expect(current.dispatch).not.toHaveBeenCalled()

  // The user starts it, and nothing in Orca notices before the retry.
  list.mockResolvedValue(['agent-send'])
  expect(await send()).toMatchObject({ ok: true, result: { status: 'accepted' } })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
})

it('sends a person’s message to a stopped distro', async () => {
  const { runtime, rig: current } = await chatIn('person-send')
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
  const answer = await dispatcher.dispatch({
    id: 'rpc',
    authToken: 'test-token',
    method: 'agent.send',
    params: { id: ADDRESS, text: 'hello' },
    orchestrationRequestId: REQUEST
  })
  expect(answer).toMatchObject({ ok: true, result: { status: 'accepted' } })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
})

it('keeps a Task ready when its chat’s distro is stopped', async () => {
  const { db, ctx, rig: current } = await chatIn('agent-dispatch')
  const task = db.tasks.createTask({ spec: 'inspect a file' })
  const dispatch = () =>
    h.call('orchestration.dispatch', { task: task.id, to: ADDRESS, inject: true }, ctx)

  await expect(dispatch()).rejects.toThrow('WSL distro agent-dispatch, which is not running')
  expect(db.tasks.getTask(task.id)?.status).toBe('ready')
  expect(current.dispatch).not.toHaveBeenCalled()

  list.mockResolvedValue(['agent-dispatch'])
  const dispatched = dispatch()
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
  await current.settleAccepted(current.dispatch.mock.calls[0]![0].clientMessageId, 'item-1')
  await dispatched
  expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
})

const agentCaller: OrchestrationSessionCaller = {
  sessionId: CHAT,
  orcaSessionId: CHAT,
  address: ADDRESS,
  terminalHandle: null,
  paneKey: null,
  workspaceId: HOST_TEST_LOCATION.workspaceId
}

it.each([
  { worktree: 'existing', distro: 'worker-existing' },
  { worktree: 'folder', distro: 'worker-folder' },
  { worktree: 'new-top-level', distro: 'worker-new' }
])('starts no agent’s worker in a stopped distro ($worktree worktree)', async (target) => {
  const { db, ctx, runtime } = await chatIn(target.distro)
  const path = `\\\\wsl.localhost\\${target.distro}\\home\\dev\\repo`
  const { catalog, host, workspaceCreation } = runtime.parts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
  const place = { id: `repo::${path}`, repoId: 'repo', path } as never
  const shown = vi.spyOn(catalog, 'showManagedTerminalWorkspace').mockResolvedValue(place)
  if (target.worktree === 'folder') {
    shown.mockRejectedValue(new Error(wslDistroHoldMessage(target.distro, 'stopped')))
  }
  vi.spyOn(runtime, 'showRepo').mockResolvedValue(place)
  vi.spyOn(host, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    { getSettings: () => ({ workspaceDir: 'C:\\work' }), getProjects: () => [] } as never
  )
  const create = vi.spyOn(workspaceCreation, 'createManagedWorktree')
  const run = db.runs.createRun({
    objective: 'Work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CHAT
  })
  const task = db.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const start = h.call(
    'orchestration.workerStart',
    {
      run: run.id,
      task: task.id,
      from: ADDRESS,
      agent: 'codex',
      ...(target.worktree === 'new-top-level'
        ? { worktree: target.worktree, repo: 'id:repo' }
        : { worktree: `id:repo::${path}` })
    },
    { ...ctx, orchestrationCaller: agentCaller }
  )
  await expect(start).rejects.toThrow(`WSL distro ${target.distro}, which is not running`)
  expect(db.tasks.getTask(task.id)?.status).toBe('ready')
  expect(create).not.toHaveBeenCalled()
})
