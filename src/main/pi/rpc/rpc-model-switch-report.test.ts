import { expect, it } from 'vitest'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { piScriptedChild } from './pi-scripted-child.test-fixture'
import { PiRpcSessionAdapter } from './rpc-session-adapter'

const target = { sessionId: 's', fence: 1 }

it('reports the model Pi says it switched to at once, whatever fails later', async () => {
  const child = piScriptedChild()
  child.holdHandshakes = false
  const { resolvePiLaunch, openPiConnection, readProcessStartTime } = child.deps
  if (!resolvePiLaunch || !openPiConnection) {
    throw new Error('Pi requires a scripted launch and transport')
  }
  const steps: string[] = []
  const replies = new Map<string, () => unknown>()
  const adapter = new PiRpcSessionAdapter({
    resolveLaunch: resolvePiLaunch,
    openConnection: (launch, handlers) => {
      const connection = openPiConnection(launch, handlers)
      const request = connection.request.bind(connection)
      const close = connection.close.bind(connection)
      connection.close = () => new Promise((resolve) => setImmediate(() => resolve(close())))
      connection.request = async (command, params, options) => {
        const reply = replies.get(command)
        if (command.startsWith('set_')) {
          steps.push(command)
        }
        return reply ? reply() : request(command, params, options)
      }
      return connection
    },
    readProcessStartTime,
    logger: recordingStructuredAgentSessionLogger().logger,
    onLifecycle: (event) => {
      if (event.type === 'options-reported') {
        steps.push(`report ${event.reportedModel ?? event.reportedOptions.model}`)
      }
    },
    onSettled: () => {}
  })
  const acquired = await adapter.acquire({
    identity: { ...target, workspaceId: 'w', hostId: 'local', agent: 'pi', providerHandle: null },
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
  await expect.poll(() => steps).toEqual(['report scripted/model-1'])

  const refuse = () => {
    throw new Error('refused')
  }
  const send = async (model: string, effort?: string) => {
    steps.length = 0
    await adapter
      .dispatch({
        ...target,
        clientMessageId: `c-${model}`,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] },
        executionOptions: { model, ...(effort ? { effort } : {}) },
        beforeDispatch: refuse
      })
      .catch(() => undefined)
    return [...steps]
  }
  const pick = async (value: string) => {
    steps.length = 0
    await adapter.setOption({ ...target, key: 'model', value })
    return [...steps]
  }

  replies.set('set_model', refuse)
  expect(await send('scripted/b')).toEqual(['set_model'])
  replies.set('set_model', () => ({ provider: 'scripted', id: 'rerouted' }))
  replies.set('set_thinking_level', refuse)
  expect(await send('scripted/b', 'high')).toEqual([
    'set_model',
    'report scripted/rerouted',
    'set_thinking_level'
  ])
  expect(await send('scripted/b')).toEqual([])
  expect(await pick('scripted/c')).toEqual(['set_model'])
  replies.set('set_model', () => ({}))
  expect(await pick('scripted/d')).toEqual(['set_model', 'report default'])
  replies.set('set_model', () => {
    void adapter.closeSession('s')
    return { provider: 'scripted', id: 'e' }
  })
  expect(await pick('scripted/e')).not.toContain('report scripted/e')
})
