import { expect, it } from 'vitest'
import {
  CodexAppServerRequestError,
  CodexAppServerTimeoutError
} from '../../app-server/codex-app-server-request-error'
import { fakeCodex } from '../../app-server/shared-servers/codex-shared-server-pool-fixture'
import { runWithCodexHistoricalReplay } from '../launch/codex-auth-retirement'
import { openCodexVoice, routeCodexVoice } from './codex-voice'

it('refuses to open audio against a stale lease or read-only run', async () => {
  const connection = await fakeCodex().connect({})
  const session = { threadId: 'current', fence: 3, connection, ended: false }
  expect(() => openCodexVoice(session, 2, 'offer', () => {})).toThrow('Codex voice is unavailable')
  expect(() =>
    openCodexVoice({ ...session, readOnly: 'look-around' }, 3, 'offer', () => {})
  ).toThrow('Codex voice is unavailable')
})

it('keeps replayed and foreign answers out of a live call and fences a late hang-up', async () => {
  const connection = await fakeCodex().connect({})
  const session = { threadId: 'current', fence: 3, connection, ended: false }
  const received: (string | null)[] = []
  const open = () => openCodexVoice(session, 3, 'offer', (answer) => received.push(answer))
  const answer = (sdp: string, threadId = 'current') =>
    routeCodexVoice(session, 'thread/realtime/sdp', { threadId, sdp })

  const hangUp = open()
  answer('another chat', 'sibling')
  runWithCodexHistoricalReplay(session, true, () => answer('replay'))
  answer('first')
  routeCodexVoice(session, 'thread/realtime/closed', { threadId: 'current' })
  const finish = open()
  hangUp()
  answer('second')
  answer('duplicate')
  expect(received).toEqual(['first', null, 'second'])
  finish()
})

it.each(['hangup', 'error'])('waits for closed after a pending start and %s', async (reason) => {
  const start = Promise.withResolvers<unknown>()
  const stopping = Promise.withResolvers<void>()
  const connection = await fakeCodex().connect({})
  connection.request = async (method) => {
    if (method === 'thread/realtime/start') {
      return start.promise
    }
    if (method === 'thread/realtime/stop') {
      stopping.resolve()
    }
    return {}
  }
  const session = { threadId: 'current', fence: 2, connection, ended: false }
  const received: (string | null)[] = []
  const open = () => openCodexVoice(session, 2, 'offer', (answer) => received.push(answer))
  const send = (method: string, sdp?: string) =>
    routeCodexVoice(session, `thread/realtime/${method}`, { threadId: 'current', sdp })
  const stop = open()
  if (reason === 'error') {
    send('error')
  } else {
    stop()
  }
  expect(open).toThrow('Codex voice is unavailable')
  start.resolve({})
  await stopping.promise
  send('sdp', 'late')
  expect(open).toThrow('Codex voice is unavailable')
  send('closed')
  await new Promise<void>((resolve) => setImmediate(resolve))
  const finish = open()
  send('sdp', 'next')
  expect(received).toEqual([null, 'next'])
  finish()
})

it.each(['refused', 'accepted'])(
  'retries a %s stop without admitting a successor until teardown is confirmed',
  async (outcome) => {
    const connection = await fakeCodex().connect({})
    const stopping = Promise.withResolvers<void>()
    const retry = Promise.withResolvers<never>()
    let retryStarted = false
    let firstStop = true
    connection.request = async (method) => {
      if (method === 'thread/realtime/stop') {
        if (firstStop) {
          firstStop = false
          return stopping.promise
        }
        retryStarted = true
        return retry.promise
      }
      return {}
    }
    const session = { threadId: 'current', fence: 3, connection, ended: false }
    const received: (string | null)[] = []
    const open = () => openCodexVoice(session, 3, 'offer', (answer) => received.push(answer))
    const hangUp = open()
    hangUp()
    await Promise.resolve()
    if (outcome === 'refused') {
      stopping.reject(
        new CodexAppServerRequestError('thread/realtime/stop', -32600, 'stop refused')
      )
    } else {
      stopping.resolve()
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(() => openCodexVoice(session, 2, 'offer', () => {})).toThrow(
      'Codex voice is unavailable'
    )
    expect(retryStarted).toBe(false)
    expect(open).toThrow('Codex voice is unavailable')
    await Promise.resolve()
    expect(retryStarted).toBe(true)
    expect(open).toThrow('Codex voice is unavailable')
    routeCodexVoice(session, 'thread/realtime/closed', { threadId: 'current' })
    expect(open).toThrow('Codex voice is unavailable')
    retry.reject(new CodexAppServerRequestError('thread/realtime/stop', -32600, 'already closed'))
    await new Promise<void>((resolve) => setImmediate(resolve))
    const finish = open()
    hangUp()
    routeCodexVoice(session, 'thread/realtime/sdp', { threadId: 'current', sdp: 'next' })
    expect(received).toEqual([null, 'next'])
    finish()
  }
)

it('does not admit a successor after a closure with an unknown stop outcome', async () => {
  const connection = await fakeCodex().connect({})
  const stopping = Promise.withResolvers<never>()
  const stopStarted = Promise.withResolvers<void>()
  connection.request = async (method) => {
    if (method === 'thread/realtime/stop') {
      stopStarted.resolve()
      return stopping.promise
    }
    return {}
  }
  const session = { threadId: 'current', fence: 3, connection, ended: false }
  const received: (string | null)[] = []
  const open = () => openCodexVoice(session, 3, 'offer', (answer) => received.push(answer))
  open()()
  await stopStarted.promise
  routeCodexVoice(session, 'thread/realtime/closed', { threadId: 'current' })
  stopping.reject(new CodexAppServerTimeoutError('stop timed out'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(open).toThrow('Codex voice is unavailable')
  routeCodexVoice(session, 'thread/realtime/closed', { threadId: 'current' })
  expect(open).toThrow('Codex voice is unavailable')
  expect(received).toEqual([null])
})
