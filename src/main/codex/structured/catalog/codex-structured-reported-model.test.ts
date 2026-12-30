import { expect, it } from 'vitest'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerConnectionHandlers } from '../../app-server/codex-app-server-connection-types'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'

async function openedCodex() {
  const target = { sessionId: 's', fence: 1 }
  let handlers: CodexAppServerConnectionHandlers = {}
  let turns = 0
  let onTurnStart: () => void = () => {}
  let reported: string | undefined
  const notify = (method: string, params: Record<string, unknown>) =>
    handlers.onNotification?.(method, { threadId: 't', ...params })
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: 'codex',
      args: ['app-server'],
      cwd: '/tmp',
      codexHome: '/tmp',
      resumeThreadId: null
    }),
    openConnection: async (_launch, opened) => {
      handlers = opened ?? {}
      await handlers.onSpawned?.(42_000)
      return {
        pid: 42_000,
        closed: false,
        request: async (method: string) => {
          if (method === 'thread/start') {
            return { thread: { id: 't', turns: [] }, model: 'gpt-a' }
          }
          if (method === 'turn/start') {
            onTurnStart()
            return { turn: { id: `turn-${++turns}`, status: 'inProgress' } }
          }
          if (method === 'turn/steer') {
            return { turnId: `turn-${turns}` }
          }
          return method.endsWith('/list') ? { data: [] } : {}
        },
        notify: () => {},
        respond: () => true,
        respondWithError: () => {},
        close: async () => true
      }
    },
    readProcessStartTime: async () => 1,
    sharedServers: () => false,
    onEvent: (event) => {
      if (event.type === 'options-reported') {
        reported = event.reportedModel
      }
    }
  })
  const acquired = await adapter.acquire({
    identity: {
      ...target,
      workspaceId: 'w',
      hostId: 'local',
      agent: 'codex',
      providerHandle: null
    },
    fence: 1,
    spawnToken: 'spawn',
    events: {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      tryAppendTransition: () => ({ accepted: true })
    }
  })
  await adapter.open({ ...target, ...acquired, signal: new AbortController().signal })
  const names = (model: string) => () =>
    notify('thread/settings/updated', { threadSettings: { model, effort: null } })
  let sends = 0
  const send = async (
    model: string,
    { before, during }: { before?: () => void; during?: () => void } = {}
  ) => {
    onTurnStart = during ?? (() => {})
    await adapter.dispatch({
      ...target,
      clientMessageId: `c-${++sends}`,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] },
      executionOptions: { model },
      beforeDispatch: async () => before?.()
    })
    return reported
  }
  const turn = (status: 'started' | 'completed') =>
    notify(`turn/${status}`, {
      turn: {
        id: `turn-${turns}`,
        status: status === 'started' ? 'inProgress' : 'completed',
        items: []
      }
    })
  return { send, names, turn, close: () => adapter.closeSession?.('s') }
}

it('withdraws a model Codex named before the switch was written, never one it named after', async () => {
  const { send, names, turn, close } = await openedCodex()
  const next = async (...args: Parameters<typeof send>) => {
    const shown = await send(...args)
    turn('started')
    turn('completed')
    return shown
  }
  expect(await next('gpt-a')).toBe('gpt-a')
  expect(await next('gpt-b', { before: names('gpt-a') })).toBe('default')
  expect(await next('gpt-b')).toBe('default')
  expect(await next('gpt-a')).toBe('default')
  // The same name as before the withdrawal is still a new report.
  expect(await next('gpt-a', { during: names('gpt-a') })).toBe('gpt-a')
  expect(await next('gpt-c', { during: names('gpt-c-rerouted') })).toBe('gpt-c-rerouted')
  expect(await next('gpt-c')).toBe('gpt-c-rerouted')
  const refuse = () => {
    throw new CodexAppServerRequestError('turn/start', -32000, 'refused')
  }
  expect(await send('gpt-d', { during: refuse })).toBe('gpt-c-rerouted')
  expect(await send('gpt-c')).toBe('gpt-c-rerouted')
  turn('started')
  // Joins the running turn, whose model stands.
  expect(await send('gpt-d', { before: names('gpt-c') })).toBe('gpt-c')
  await close()
})
