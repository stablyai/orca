import { expect, it, vi } from 'vitest'
import { LarkNativeProgress } from './lark-native-progress'
import type { LarkRestClient } from './lark-rest-client'

function writer() {
  const client = {
    create: vi
      .fn<LarkRestClient['nativeProgress']['create']>()
      .mockResolvedValue({ cotId: 'cot', messageId: 'om' }),
    append: vi.fn<LarkRestClient['nativeProgress']['append']>().mockResolvedValue(undefined),
    fail: vi.fn<LarkRestClient['nativeProgress']['fail']>().mockResolvedValue(undefined)
  }
  const stream = new LarkNativeProgress(client, 42, 'oc_chat', 'om_root')
  return { stream, client }
}

it('serializes writes, coalesces backlog and closes the same run after its final update', async () => {
  const { stream, client } = writer()
  const first = Promise.withResolvers<void>()
  client.append.mockReturnValueOnce(first.promise)
  stream.update('Reading')
  await vi.waitFor(() => expect(client.append).toHaveBeenCalledOnce())
  stream.update('Searching')
  stream.update('Editing')
  stream.finish(true)
  stream.update('Stale')
  expect(client.append).toHaveBeenCalledOnce()
  first.resolve()
  await vi.waitFor(() => expect(client.append).toHaveBeenCalledTimes(2))
  expect(client.create).toHaveBeenCalledWith('oc_chat', 'om_root')
  const events = client.append.mock.calls.flatMap(([, , batch]) => batch)
  expect(events.map((e) => e.event_type)).toEqual([
    'RUN_STARTED',
    'TEXT_MESSAGE_START',
    'TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_END',
    'TEXT_MESSAGE_START',
    'TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_END',
    'RUN_FINISHED'
  ])
  expect(JSON.parse(events[2].content).delta).toBe('Reading')
  expect(JSON.parse(events[5].content).delta).toBe('Editing')
  expect(JSON.parse(events[7].content)).toEqual({
    ...JSON.parse(events[0].content),
    status: 'done'
  })
  expect(events.every((e, i) => !i || e.timestamp > events[i - 1].timestamp)).toBe(true)
})

it('closes a late creation after cancellation without posting stale activity', async () => {
  const { stream, client } = writer()
  stream.update('Reading')
  stream.finish(false)
  await vi.waitFor(() => expect(client.fail).toHaveBeenCalledWith('cot', 'om'))
  expect(client.append).not.toHaveBeenCalled()
})

it('retires a rejected stream once without reopening it on every update', async () => {
  const { stream, client } = writer()
  client.append.mockRejectedValueOnce(new Error('rejected'))
  stream.update('Reading')
  await vi.waitFor(() => expect(client.fail).toHaveBeenCalledOnce())
  stream.update('Editing')
  stream.finish(true)
  expect(client.create).toHaveBeenCalledOnce()
  expect(client.append).toHaveBeenCalledOnce()
})

it('rejects copied and repeated Stop actions and permits retry after refusal', async () => {
  const { stream, client } = writer()
  stream.update('Reading')
  await vi.waitFor(() => expect(client.append).toHaveBeenCalledOnce())
  const click = {
    appId: 'app',
    operatorOpenId: 'owner',
    openChatId: 'oc_chat',
    openMessageId: 'om',
    actionTag: 'cot_stop',
    actionValue: { cot_id: 'cot', message_id: 'om' }
  }
  expect(stream.matches({ ...click, openChatId: 'different' })).toBe(false)
  expect(stream.matches({ ...click, openMessageId: 'different' })).toBe(false)
  expect(stream.matches({ ...click, actionValue: { cot_id: 'cot', message_id: 'other' } })).toBe(
    false
  )
  expect(stream.matches(click)).toBe(true)
  const cancelled = Promise.withResolvers<boolean>()
  const pending = stream.stop(() => cancelled.promise)
  expect(stream.matches(click)).toBe(false)
  cancelled.resolve(false)
  await pending
  expect(stream.matches(click)).toBe(true)
  stream.finish(true)
  expect(stream.matches(click)).toBe(false)
})
