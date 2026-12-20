import { describe, expect, it, vi } from 'vitest'
import { createChatNamingPushPersist, readHostNaming } from './remote-runtime-chat-naming-wiring'
import { createRemoteRuntimeHostChatNamingPushState } from './remote-runtime-host-chat-naming-push'

const succeed = (result: unknown) => async () => ({
  id: 'settings.get',
  ok: true as const,
  result,
  _meta: { runtimeId: 'remote-x' }
})

describe('readHostNaming', () => {
  it('returns an explicit host value', async () => {
    await expect(
      readHostNaming(succeed({ settings: { antigravityChatNaming: true } }))
    ).resolves.toBe(true)
    await expect(
      readHostNaming(succeed({ settings: { antigravityChatNaming: false } }))
    ).resolves.toBe(false)
  })

  it('returns undefined when the host reports no value', async () => {
    await expect(readHostNaming(succeed({ settings: {} }))).resolves.toBeUndefined()
    await expect(
      readHostNaming(succeed({ settings: { antigravityChatNaming: 'yes' } }))
    ).resolves.toBeUndefined()
  })

  it.each([
    ['a string result', 'nope'],
    ['a null result', null],
    ['a string settings reply', { settings: 'nope' }]
  ])('rejects %s instead of guessing a value', async (_label, result) => {
    await expect(readHostNaming(succeed(result))).rejects.toThrow('unreadable settings reply')
  })

  it('rejects when settings.get errors', async () => {
    const fail = async () => ({
      id: 'settings.get',
      ok: false as const,
      error: { code: 'internal', message: 'host unavailable' }
    })
    await expect(readHostNaming(fail)).rejects.toThrow('host unavailable')
  })
})

describe('createChatNamingPushPersist', () => {
  it('fails visibly when the store has no durable flush', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState({ 'remote-x': { pending: true } })
    const persist = createChatNamingPushPersist({} as never, state)
    await expect(persist()).rejects.toThrow('cannot durably save')
  })

  it('flushes the serialized state through updateSettingsAndFlush', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-x': { snapshot: false, pending: true }
    })
    const updateSettingsAndFlush = vi.fn(async () => ({}))
    const persist = createChatNamingPushPersist({ updateSettingsAndFlush } as never, state)
    await persist()
    expect(updateSettingsAndFlush).toHaveBeenCalledWith({
      remoteHostChatNamingPushState: {
        'remote-x': { snapshot: false, pending: true, uncertain: true }
      }
    })
  })

  it('propagates flush failures instead of scheduling silently', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState()
    const updateSettingsAndFlush = vi.fn(async () => {
      throw new Error('flush failed')
    })
    const persist = createChatNamingPushPersist({ updateSettingsAndFlush } as never, state)
    await expect(persist()).rejects.toThrow('flush failed')
  })
})
