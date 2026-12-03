// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { HotelHostInfo } from './model/hotel-inventory'
import { useHotelMail } from './use-hotel-mail'

type Observer = { onEvent: (frame: unknown) => void }
type Stream = { target: { kind: string }; observer: Observer; closed: boolean }
const rpc = vi.hoisted(() => {
  const opened: Stream[] = []
  return { opened }
})
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    target: { kind: string },
    _method: unknown,
    _params: unknown,
    observer: Observer
  ) => {
    const stream = { target, observer, closed: false }
    rpc.opened.push(stream)
    return {
      unsubscribe: () => {
        stream.closed = true
      }
    }
  }
}))
afterEach(() => {
  cleanup()
  rpc.opened.length = 0
})

const LOCAL: HotelHostInfo = { id: 'local', label: 'This computer', available: true }
const PAIRED = 'runtime:env-1'

function hosts(pairedAvailable: boolean | null): Map<string, HotelHostInfo> {
  const listed = new Map([[LOCAL.id, LOCAL]])
  if (pairedAvailable !== null) {
    listed.set(PAIRED, { id: PAIRED, label: 'Worker Host', available: pairedAvailable })
  }
  return listed
}

function message(id: string) {
  return {
    type: 'message',
    message: {
      id,
      sequence: 1,
      type: 'status',
      from: { address: 'term_a' },
      to: { address: 'term_b' },
      subject: id,
      body: '',
      storedAt: '2026-12-03T00:00:00.000Z'
    }
  }
}

const streamsTo = (kind: string) => rpc.opened.filter((stream) => stream.target.kind === kind)

it('keeps a healthy stream open while another computer comes and goes, and closes all when hidden', async () => {
  const initialProps: { active: boolean; paired: boolean | null } = { active: true, paired: null }
  const hook = renderHook(
    (props: typeof initialProps) =>
      useHotelMail({ active: props.active, hosts: hosts(props.paired), residents: [] }),
    { initialProps }
  )
  await act(async () => {})
  expect(streamsTo('local')).toHaveLength(1)
  const local = streamsTo('local')[0]!
  await act(async () => local.observer.onEvent({ type: 'ready' }))
  expect(hook.result.current.status.get('local')).toBe('live')

  // The paired computer appears, answers, then stops answering: only its own stream opens and closes.
  hook.rerender({ active: true, paired: false })
  hook.rerender({ active: true, paired: true })
  await act(async () => {})
  expect(streamsTo('environment')).toHaveLength(1)
  hook.rerender({ active: true, paired: false })
  await act(async () => {})
  expect(streamsTo('environment')[0]!.closed).toBe(true)
  expect(hook.result.current.status.get(PAIRED)).toBe('unavailable')
  expect(streamsTo('local')).toHaveLength(1)
  expect(local.closed).toBe(false)
  expect(hook.result.current.status.get('local')).toBe('live')

  // Mail the local computer stores across those changes still arrives on its first stream.
  await act(async () => local.observer.onEvent(message('m-after-change')))
  expect(hook.result.current.mail.exchanges[0]?.messages[0]?.id).toBe('m-after-change')

  // Hiding the Hotel drops every stream and everything shown.
  hook.rerender({ active: false, paired: false })
  await act(async () => {})
  expect(local.closed).toBe(true)
  expect(hook.result.current.mail.exchanges).toHaveLength(0)
  expect(hook.result.current.status.size).toBe(0)

  // A later visit opens a fresh stream, so nothing stored meanwhile replays.
  hook.rerender({ active: true, paired: false })
  await act(async () => {})
  expect(streamsTo('local')).toHaveLength(2)
  expect(hook.result.current.status.get('local')).toBe('connecting')
})
