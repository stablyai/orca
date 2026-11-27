// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  SkillCloudOperation,
  SkillCloudOwnedShare
} from '../../../../../shared/skills/sharing/skill-cloud-contract'
import { useOwnedSkillShares } from './use-owned-skill-shares'

type ShareInventory = SkillCloudOperation<SkillCloudOwnedShare[]>

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const firstShare: SkillCloudOwnedShare = {
  id: 'first',
  url: 'https://example.com/first',
  packageId: 'skills',
  name: 'Skills',
  description: '',
  createdAt: '2026-01-01T00:00:00Z'
}
const secondShare: SkillCloudOwnedShare = {
  ...firstShare,
  id: 'second',
  url: 'https://example.com/second'
}
const inventory: ShareInventory = {
  status: 'ok',
  value: [firstShare, secondShare]
}
const revokeSuccess: SkillCloudOperation<void> = { status: 'ok', value: undefined }
const reconnectRequired = { status: 'reconnect-required' } as const

async function renderLoadedShares(
  skills: Pick<Window['api']['skills'], 'listOwnedShares' | 'revokeShare'>
) {
  vi.stubGlobal('api', { skills })
  const { result } = renderHook(useOwnedSkillShares)
  await waitFor(() => expect(result.current.shares).toEqual([firstShare, secondShare]))
  return result
}

it('keeps a revoked share out of a refresh that started before the revoke completed', async () => {
  const refresh = Promise.withResolvers<ShareInventory>()
  const result = await renderLoadedShares({
    listOwnedShares: vi.fn().mockResolvedValueOnce(inventory).mockReturnValueOnce(refresh.promise),
    revokeShare: async () => revokeSuccess
  })

  act(() => result.current.refresh())
  expect(result.current.loading).toBe(true)
  await act(() => result.current.revoke(firstShare))
  expect(result.current.shares).toEqual([secondShare])

  await act(async () => refresh.resolve(inventory))
  expect(result.current.shares).toEqual([secondShare])
  expect(result.current.loading).toBe(false)
})

it('ignores an inventory error that arrives after a successful revoke', async () => {
  const refresh = Promise.withResolvers<ShareInventory>()
  const result = await renderLoadedShares({
    listOwnedShares: vi
      .fn()
      .mockResolvedValueOnce(inventory)
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(reconnectRequired),
    revokeShare: async () => revokeSuccess
  })

  act(() => result.current.refresh())
  await act(() => result.current.revoke(firstShare))
  await act(async () => refresh.resolve(reconnectRequired))
  expect(result.current.shares).toEqual([secondShare])
  expect(result.current.error).toBeNull()
  expect(result.current.loading).toBe(false)

  act(() => result.current.refresh())
  await waitFor(() => expect(result.current.error).not.toBeNull())
})

it.each([
  [
    'an error status',
    (refresh: PromiseWithResolvers<ShareInventory>) => refresh.resolve(reconnectRequired)
  ],
  [
    'a rejection',
    (refresh: PromiseWithResolvers<ShareInventory>) => refresh.reject(new Error('Offline'))
  ]
] as const)(
  'clears an overlapping inventory error after successful revoke (%s)',
  async (_, fail) => {
    const refresh = Promise.withResolvers<ShareInventory>()
    const revoke = Promise.withResolvers<SkillCloudOperation<void>>()
    const result = await renderLoadedShares({
      listOwnedShares: vi
        .fn()
        .mockResolvedValueOnce(inventory)
        .mockReturnValueOnce(refresh.promise),
      revokeShare: () => revoke.promise
    })

    act(() => {
      result.current.refresh()
      void result.current.revoke(firstShare)
    })
    await act(async () => fail(refresh))
    expect(result.current.error).not.toBeNull()

    await act(async () => revoke.resolve(revokeSuccess))
    expect(result.current.shares).toEqual([secondShare])
    expect(result.current.error).toBeNull()
    expect(result.current.loading).toBe(false)
  }
)

it('keeps pending revokes busy independently and preserves a sibling revoke failure', async () => {
  const refresh = Promise.withResolvers<ShareInventory>()
  const first = Promise.withResolvers<SkillCloudOperation<void>>()
  const second = Promise.withResolvers<SkillCloudOperation<void>>()
  const result = await renderLoadedShares({
    listOwnedShares: vi.fn().mockResolvedValueOnce(inventory).mockReturnValueOnce(refresh.promise),
    revokeShare: (id) => (id === 'first' ? first.promise : second.promise)
  })

  act(() => {
    void result.current.revoke(firstShare)
    void result.current.revoke(secondShare)
    result.current.refresh()
  })
  expect(result.current.busyShareIds).toEqual(new Set(['first', 'second']))

  await act(async () => second.resolve(reconnectRequired))
  expect(result.current.busyShareIds).toEqual(new Set(['first']))
  const revokeError = result.current.error
  expect(revokeError).not.toBeNull()

  await act(async () => refresh.reject(new Error('Offline')))
  await act(async () => first.resolve(revokeSuccess))
  expect(result.current.busyShareIds).toEqual(new Set())
  expect(result.current.shares).toEqual([secondShare])
  expect(result.current.error).toBe(revokeError)
})
