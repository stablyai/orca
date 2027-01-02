import { expect, it } from 'vitest'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import type { ZcodeAppServerHandlers } from '../app-server/zcode-app-server-connection-types'
import { ZCODE_STRUCTURED_AGENT } from './launch/zcode-structured-agent-definition'
import { ZcodeStructuredSessionAdapter } from './session-lifecycle/zcode-structured-session-adapter'

const target = { sessionId: 's', fence: 1 }
const noop = () => {}

async function openAdapter(settings?: Record<string, unknown>) {
  let handlers: ZcodeAppServerHandlers = {}
  const requests: string[] = []
  const replies: unknown[] = []
  const adapter = new ZcodeStructuredSessionAdapter({
    onLifecycle: noop,
    onChildWorkEvidence: noop,
    onDispatchSettledLate: noop,
    resolveEnvironment: async () => ({}),
    readProcessStartTime: async () => 1,
    resolveWorkspacePath: async () => '/tmp',
    resolveLaunch: async () => ({
      command: 'zcode',
      args: [],
      runtimeKind: 'standalone-cli',
      cwd: '/tmp',
      env: {},
      envToDelete: [],
      resumeSessionId: null,
      forkedFromSessionId: null,
      readOnly: null,
      mcpServers: []
    }),
    openConnection: (_launch, received = {}) => {
      handlers = received
      return {
        pid: 1,
        closed: false,
        spawned: Promise.resolve(),
        stderrTail: () => '',
        request: async (method: string) => {
          requests.push(method)
          const create = { session: { sessionId: 'z1' }, ...(settings ? { settings } : {}) }
          return JSON.parse(JSON.stringify(method === 'session/create' ? create : {}))
        },
        notify: noop,
        respond: (frameId, reply) => replies.push([frameId, reply]),
        respondWithError: noop,
        pauseReading: noop,
        resumeReading: noop,
        close: async () => true,
        forceClose: async () => true
      }
    }
  })
  const router = new StructuredAgentSessionAdapterRouter(
    new StructuredAgentRegistry([{ definition: ZCODE_STRUCTURED_AGENT, adapter }]),
    () => adapter.closeAll()
  )
  const acquired = await router.acquire({
    identity: {
      ...target,
      agent: 'zcode',
      workspaceId: 'w',
      hostId: 'local',
      providerHandle: null
    },
    fence: 1,
    spawnToken: 's',
    events: {
      appendItem: noop,
      appendTombstone: noop,
      publish: noop,
      tryAppendTransition: () => ({ accepted: true })
    }
  })
  await router.open({ ...target, ...acquired, signal: new AbortController().signal })
  requests.length = 0
  return { adapter, router, handlers, requests, replies }
}

it('keeps a late Stop for an older turn from ending the newer turn', async () => {
  const { adapter, handlers, requests, replies } = await openAdapter()
  handlers.onNotification?.('session/event', { type: 'turn.started', payload: { turnId: 't2' } })
  handlers.onRequest?.('interaction/requestPermission', { requestId: 'r1', toolName: 'Bash' }, 30)
  const cancel = (turnId: string) =>
    adapter.cancelTurn({ ...target, turnId, resolveLiveTurnId: async () => 'p:zcode:t2' })

  expect(await cancel('p:zcode:t1')).toEqual({
    cancelled: false,
    refusal: { turnNotRunning: true }
  })
  expect(requests).toEqual([])
  expect(replies).toEqual([])

  expect(await cancel('p:zcode:t2')).toEqual({ cancelled: true, turnId: 'p:zcode:t2' })
  expect(requests).toEqual(['session/stop', 'v4/command'])
  expect(replies).toEqual([[30, { decision: 'deny', reason: 'Cancelled by user' }]])
})

it('reports live options through the router and rejects stale or exited sessions', async () => {
  const { adapter, router, handlers } = await openAdapter({
    permission: { mode: 'edit', planEnabled: true },
    thoughtLevel: { current: 'high', available: ['high'], defaultLevel: 'high' },
    model: {
      current: { providerId: 'zai', modelId: 'glm-5' },
      available: [{ providerId: 'zai', modelId: 'glm-5', name: 'GLM-5' }]
    }
  })
  const expectedModel = {
    id: 'zai/glm-5',
    label: 'GLM-5',
    efforts: [{ value: 'high', label: 'high' }],
    defaultEffort: 'high',
    isDefault: true
  }

  expect(await router.readOptions(target)).toEqual({
    models: [expectedModel],
    catalogListing: { models: [expectedModel] },
    current: {
      model: 'zai/glm-5',
      effort: 'high',
      interactionMode: 'plan',
      confirmed: ['model', 'effort'],
      reportedPermissionMode: 'accept-edits'
    }
  })

  await expect(router.readOptions({ ...target, fence: 2 })).rejects.toThrow(
    'ZCode session is not active'
  )
  handlers.onExit?.(new Error('exited'), {
    requestedClose: false,
    code: 1,
    signal: null,
    processless: false,
    stderr: '',
    processExit: { root: 'exited', workload: 'exited' }
  })
  expect(adapter.hasOwnedAcquisition('s')).toBe(true)
  await expect(router.readOptions(target)).rejects.toThrow('ZCode session is not active')
})

it('keeps unknown models and omits unconfirmed permission modes', async () => {
  const { adapter, router, handlers } = await openAdapter()
  expect(await router.readOptions(target)).toEqual({
    models: [],
    modelsKnown: false,
    current: { interactionMode: 'default', confirmed: [] }
  })

  handlers.onNotification?.('session/event', { type: 'session.updated', payload: { mode: 'plan' } })
  await adapter.setOption({ ...target, key: 'permissionMode', value: 'full-access' })
  expect(await router.readOptions(target)).toEqual({
    models: [],
    modelsKnown: false,
    current: { interactionMode: 'plan', confirmed: [] }
  })
})
