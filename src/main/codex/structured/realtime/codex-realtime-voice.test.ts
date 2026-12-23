import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CodexRealtimeVoice } from './codex-realtime-voice'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup() {
  const sent: string[] = []
  const connection = {
    closed: false,
    request: async (method: string) => {
      sent.push(method.replace('thread/realtime/', ''))
      return {}
    }
  } as unknown as CodexSession['connection']
  const session = { connection, threadId: 'thread', ended: false } as unknown as CodexSession
  const voice = new CodexRealtimeVoice(new Map([['chat', session]]))
  const ended: string[] = []
  const start = (name: string) =>
    voice.start({
      sessionId: 'chat',
      sdp: name,
      model: 'model',
      instructions: '',
      emit: (event) => {
        if (event.type === 'ended') {
          ended.push(`${name}: ${event.reason}`)
        }
      }
    })
  const closed = () =>
    voice.observe('chat', connection, 'thread/realtime/closed', {
      threadId: 'thread',
      reason: 'requested'
    })
  const calls = () => sent.filter((method) => method === 'start' || method === 'stop')
  return { start, closed, calls, ended }
}

it('starts the next call only after Codex confirms the last one closed', async () => {
  const { start, closed, calls, ended } = setup()
  const first = start('first')
  await vi.advanceTimersByTimeAsync(0)
  first.stop()
  const abandoned = start('abandoned')
  abandoned.stop()
  start('second')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(calls()).toEqual(['start', 'stop'])
  closed()
  await vi.advanceTimersByTimeAsync(0)
  expect(calls()).toEqual(['start', 'stop', 'start'])
  await vi.advanceTimersByTimeAsync(6_000)
  expect(calls()).toEqual(['start', 'stop', 'start'])
  expect(ended).toEqual(['first: requested', 'abandoned: requested'])
})

it('refuses the next call when Codex never confirms', async () => {
  const { start, calls, ended } = setup()
  const first = start('first')
  await vi.advanceTimersByTimeAsync(0)
  first.stop()
  start('second')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(calls()).toEqual(['start', 'stop'])
  expect(ended.at(-1)).toBe('second: codex: the previous call is still closing')
})
