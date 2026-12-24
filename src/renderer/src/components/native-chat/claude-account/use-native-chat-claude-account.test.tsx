// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { useNativeChatClaudeAccount } from './use-native-chat-claude-account'

const reads = vi.hoisted((): { resolve: (value: unknown) => void; reject: () => void }[] => [])
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: () =>
    new Promise((resolve, reject) => {
      reads.push({ resolve, reject: () => reject(new Error('host is restarting')) })
    })
}))

const LOCAL = { kind: 'local' } as const
const answer = (pin?: { accountId: string; saved: boolean }) => ({
  status: 'ok',
  runsOn: { kind: 'system' },
  history: null,
  mismatch: false,
  ...(pin ? { pin } : {})
})
const pinOf = ({ isWorking = false, mayBeBotChat = true } = {}) =>
  renderHook(
    (props: { isWorking: boolean }) =>
      useNativeChatClaudeAccount({
        sessionId: 's1',
        target: LOCAL,
        mayBeBotChat,
        enabled: true,
        isWorking: props.isWorking,
        epoch: null
      }),
    { initialProps: { isWorking } }
  )

beforeEach(() => {
  reads.length = 0
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('says a chat has no pin only once the host answered so', async () => {
  const { result } = pinOf()
  expect(result.current.pin).toBe('unknown')
  await act(async () => reads[0].resolve(answer()))
  expect(result.current.pin).toBeUndefined()
})

it('does not take a failed read or a running turn for no pin', async () => {
  const failed = pinOf()
  await act(async () => reads[0].reject())
  expect(failed.result.current.pin).toBe('unknown')
  expect(pinOf({ isWorking: true }).result.current.pin).toBe('unknown')
})

it('forgets the pin when a bot changes, until the host answers again', async () => {
  const { result } = pinOf()
  await act(async () => reads[0].resolve(answer()))
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['bot'] }))
  expect(result.current).toMatchObject({ pin: 'unknown', account: { status: 'ok' } })
  await waitFor(() => expect(reads).toHaveLength(2))
  await act(async () => reads[1].resolve(answer({ accountId: 'acct-a', saved: true })))
  expect(result.current.pin).toEqual({ accountId: 'acct-a', saved: true })
})

it('asks again after a failed read, so an unpinned chat gets its sign-in back', async () => {
  vi.useFakeTimers()
  const { result } = pinOf()
  await act(async () => reads[0].reject())
  await act(async () => vi.runOnlyPendingTimersAsync())
  expect(reads).toHaveLength(2)
  await act(async () => reads[1].reject())
  await act(async () => vi.runOnlyPendingTimersAsync())
  expect(reads).toHaveLength(3)
  await act(async () => reads[2].resolve(answer()))
  expect(result.current.pin).toBeUndefined()
})

it('a chat no bot can own keeps its answer when a bot changes', async () => {
  const { result } = pinOf({ mayBeBotChat: false })
  await act(async () => reads[0].resolve(answer()))
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['bot'] }))
  expect(reads).toHaveLength(1)
  expect(result.current.pin).toBeUndefined()
})

it.each([
  [true, 'unknown'],
  [false, undefined]
])('with no record on the host and a possible bot chat %s, the pin is %s', async (bot, pin) => {
  const { result } = pinOf({ mayBeBotChat: bot })
  await act(async () => reads[0].resolve({ status: 'none', recordMissing: true }))
  expect(result.current.pin).toBe(pin)
})

it('a retry never replaces a newer read still running', async () => {
  vi.useFakeTimers()
  const { result } = pinOf()
  await act(async () => reads[0].reject())
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['bot'] }))
  await act(async () => vi.runOnlyPendingTimersAsync())
  expect(reads).toHaveLength(2)
  await act(async () => reads[1].resolve(answer()))
  expect(result.current.pin).toBeUndefined()
})
