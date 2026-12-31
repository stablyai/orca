import { expect, it } from 'vitest'
import { ZcodeAppServerRequestError } from '../../app-server/zcode-app-server-errors'
import { ZcodeStructuredOptions } from '../options/zcode-structured-options'
import { ZcodeStructuredSession } from '../session-lifecycle/zcode-structured-session'

const noop = () => {}

it('reports the model a message switches to at once, whatever fails later', async () => {
  const steps: string[] = []
  let failing = ''
  let closing = false
  const launch = {
    command: 'zcode',
    args: [],
    runtimeKind: 'standalone-cli' as const,
    cwd: '/tmp',
    env: {},
    envToDelete: [],
    resumeSessionId: null,
    forkedFromSessionId: null,
    readOnly: null,
    mcpServers: []
  }
  const session = new ZcodeStructuredSession('s', 1, 'g', launch, {
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    eventSink: {
      appendItem: async () => {},
      tryAppendItem: () => ({ accepted: true }),
      written: async () => ({ ok: true })
    },
    onLifecycle: (event) => {
      if (event.type === 'options-reported') {
        steps.push(`report ${event.reportedModel}`)
      }
    },
    onChildWorkEvidence: noop,
    onDispatchSettledLate: noop,
    openConnection: () => ({
      pid: 1,
      closed: false,
      spawned: Promise.resolve(),
      stderrTail: () => '',
      pauseReading: noop,
      resumeReading: noop,
      request: async (method: string) => {
        steps.push(method)
        if (method === failing) {
          throw new ZcodeAppServerRequestError(method, -32000, 'refused')
        }
        if (closing && method === 'session/setModel') {
          void session.close()
        }
        return JSON.parse(
          method === 'session/create'
            ? '{"session":{"sessionId":"z1"},"settings":{"model":{"current":"z/a"}}}'
            : '{}'
        )
      },
      notify: noop,
      respond: noop,
      respondWithError: noop,
      close: async () => true,
      forceClose: async () => true
    })
  })
  const opened = await session.open({
    sessionId: 's',
    fence: 1,
    acquisitionGeneration: 'g',
    signal: new AbortController().signal
  })
  expect(opened.reportedModel).toBe('z/a')

  const send = async (model: string, effort?: string) => {
    steps.length = 0
    const { state } = await session.dispatch({
      sessionId: 's',
      fence: 1,
      clientMessageId: `c-${model}`,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] },
      executionOptions: { model, ...(effort ? { effort } : {}) },
      onExecutionSnapshot: () => steps.push('snapshot')
    })
    return [state, ...steps]
  }

  expect(await send('z/a')).toEqual(['admitted', 'snapshot', 'session/send'])
  failing = 'session/setModel'
  expect(await send('z/b')).toEqual(['rejected', 'session/setModel'])
  failing = 'session/setThoughtLevel'
  expect(await send('z/b', 'high')).toEqual([
    'rejected',
    'session/setModel',
    'report default',
    'session/setThoughtLevel'
  ])
  failing = 'session/send'
  expect(await send('z/c')).toEqual([
    'rejected',
    'session/setModel',
    'report default',
    'snapshot',
    'session/send'
  ])
  failing = ''
  closing = true
  expect(await send('z/d')).not.toContain('report default')
  expect(steps).toContain('session/close')
})

it('never takes the last used model for the one ZCode runs', async () => {
  const options = new ZcodeStructuredOptions()
  options.adoptSnapshot({ settings: { model: { current: 'z/a' } } })
  const answers = (reply: unknown) => ({
    request: async () => JSON.parse(JSON.stringify(reply))
  })
  const pick = async (reply: unknown) => {
    await options.writeOption(answers(reply), 's', 'model', 'z/b', null)
    return [options.modelEvidence.value, options.activeModel]
  }
  expect(await pick({ settings: { model: { lastUsed: 'z/a' } } })).toEqual(['default', 'z/a'])
  expect(
    await pick({ settings: { model: { lastUsed: 'z/a' } }, session: { model: 'z/c' } })
  ).toEqual(['z/c', 'z/a'])
  expect(await pick({ settings: { model: { lastUsed: 'z/a', current: 'z/b' } } })).toEqual([
    'z/b',
    'z/b'
  ])
})
