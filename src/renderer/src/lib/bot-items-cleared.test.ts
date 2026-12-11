import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

const call = vi.hoisted(() => vi.fn())
vi.mock('./bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}\u0000${bot.id}`,
  callBotRpc: call
}))

const {
  markBotItemsCleared,
  readBotItemsCleared,
  resendBotItemsCleared,
  resetBotItemsSeenForTest
} = await import('./bot-items-seen')

const bot = { id: 'b1', hostId: 'local' as const }
const failure = (code: string) =>
  new RuntimeRpcCallError({ id: '1', ok: false, error: { code, message: code } })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  resetBotItemsSeenForTest()
  call.mockReset()
})

describe('clearing every item of a bot through an event', () => {
  it('shows the clear at once and takes the lower event a host clamped it to', async () => {
    call.mockResolvedValue({ clearedThrough: 'e7' })
    markBotItemsCleared(bot, 9)
    expect(readBotItemsCleared(bot)).toBe(9)
    expect(call).toHaveBeenCalledWith(
      bot,
      'bots.items.owner.mark',
      { botId: 'b1', marks: {}, clearedThrough: 'e9' },
      { background: true }
    )
    await settle()
    expect(readBotItemsCleared(bot)).toBe(7)
  })

  it('drops a clear the host refuses, so the rows show again', async () => {
    call.mockRejectedValue(failure('invalid_argument'))
    markBotItemsCleared(bot, 9)
    await settle()
    expect(readBotItemsCleared(bot)).toBe(0)
  })

  it('keeps a clear that never reached its host and sends it again once its bot list shows it missing', async () => {
    call
      .mockRejectedValueOnce(failure('remote_runtime_unavailable'))
      .mockResolvedValue({ clearedThrough: 'e9' })
    markBotItemsCleared(bot, 9)
    await settle()
    expect(readBotItemsCleared(bot)).toBe(9)
    resendBotItemsCleared({ ...bot, itemsCleared: 0 })
    expect(call).toHaveBeenCalledTimes(2)
    await settle()
    // Held by the host from now on: its list carries the clear, and nothing goes again.
    resendBotItemsCleared({ ...bot, itemsCleared: 9 })
    resendBotItemsCleared({ ...bot, itemsCleared: 9 })
    expect(call).toHaveBeenCalledTimes(2)
    expect(readBotItemsCleared({ ...bot, itemsCleared: 0 })).toBe(0)
  })

  it('keeps at most 50 clears, never one still on its way', async () => {
    call
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValue(failure('runtime_timeout'))
    markBotItemsCleared(bot, 9)
    for (let index = 0; index < 59; index += 1) {
      markBotItemsCleared({ id: `other-${index}`, hostId: 'local' }, 5)
    }
    // Their sends failed and they wait for a resend; bot b1's is still on its way.
    await settle()
    markBotItemsCleared({ id: 'other-59', hostId: 'local' }, 5)
    expect(readBotItemsCleared(bot)).toBe(9)
    expect(readBotItemsCleared({ id: 'other-0', hostId: 'local' })).toBe(0)
    expect(readBotItemsCleared({ id: 'other-59', hostId: 'local' })).toBe(5)
  })

  it('sends every clear of one click over more than 50 bots', () => {
    call.mockImplementation(() => new Promise(() => {}))
    for (let index = 0; index < 51; index += 1) {
      markBotItemsCleared({ id: `other-${index}`, hostId: 'local' }, 5)
    }
    expect(call).toHaveBeenCalledTimes(51)
    expect(readBotItemsCleared({ id: 'other-50', hostId: 'local' })).toBe(5)
  })

  it('sends a newer clear made while one is on its way once that one lands', async () => {
    let land: (value: unknown) => void = () => {}
    call.mockImplementationOnce(() => new Promise((resolve) => (land = resolve)))
    call.mockResolvedValue({ clearedThrough: 'e12' })
    markBotItemsCleared(bot, 9)
    markBotItemsCleared(bot, 12)
    expect(call).toHaveBeenCalledTimes(1)
    land({ clearedThrough: 'e9' })
    await settle()
    expect(call).toHaveBeenLastCalledWith(
      bot,
      'bots.items.owner.mark',
      { botId: 'b1', marks: {}, clearedThrough: 'e12' },
      { background: true }
    )
    expect(readBotItemsCleared(bot)).toBe(12)
  })
})
