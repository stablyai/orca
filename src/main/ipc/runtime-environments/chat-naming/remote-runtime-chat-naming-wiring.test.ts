import { describe, expect, it } from 'vitest'
import { readHostNaming } from './remote-runtime-chat-naming-wiring'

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
