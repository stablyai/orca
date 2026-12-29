import { expect, it } from 'vitest'
import type { ZcodeAppServerHandlers } from '../app-server/zcode-app-server-connection-types'
import { ZcodeStructuredSessionAdapter } from './session-lifecycle/zcode-structured-session-adapter'

const target = { sessionId: 's', fence: 1 }
const noop = () => {}

async function openAdapter() {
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
          return JSON.parse(method === 'session/create' ? '{"session":{"sessionId":"z1"}}' : '{}')
        },
        notify: noop,
        respond: (frameId, reply) => replies.push([frameId, reply]),
        respondWithError: noop,
        close: async () => true,
        forceClose: async () => true
      }
    }
  })
  const acquired = await adapter.acquire({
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
  await adapter.open({ ...target, ...acquired, signal: new AbortController().signal })
  requests.length = 0
  return { adapter, handlers, requests, replies }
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
