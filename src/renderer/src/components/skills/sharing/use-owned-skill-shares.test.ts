// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  SkillCloudOperation,
  SkillCloudOwnedShare
} from '../../../../../shared/skills/sharing/skill-cloud-contract'
import { SkillSharedLinksView } from './SkillSharedLinksView'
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
  packageId: 'other-skills',
  url: 'https://example.com/second'
}
const inventory: ShareInventory = {
  status: 'ok',
  value: [firstShare, secondShare]
}
const revokeSuccess: SkillCloudOperation<void> = {
  status: 'ok',
  value: undefined
}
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

it('keeps the alert visible until Retry loads fresh links', async () => {
  const retry = Promise.withResolvers<ShareInventory>()
  vi.stubGlobal('api', {
    skills: {
      listOwnedShares: vi
        .fn()
        .mockResolvedValueOnce({ status: 'unconfigured', message: 'Offline' })
        .mockReturnValueOnce(retry.promise)
    }
  })
  function SharedLinks() {
    const shares = useOwnedSkillShares()
    return createElement(SkillSharedLinksView, { query: '', shares })
  }
  render(createElement(TooltipProvider, null, createElement(SharedLinks)))

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe("Couldn't refresh links")
  const retryButton = screen.getByRole('button', { name: 'Retry' })
  fireEvent.click(retryButton)
  expect(retryButton).toHaveProperty('disabled', true)
  expect(screen.getByRole('alert')).toBe(alert)

  await act(async () => retry.resolve({ status: 'ok', value: [firstShare] }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('https://example.com/first')).toBeTruthy()
})

it('keeps sign-in guidance when a refresh needs reconnection', async () => {
  vi.stubGlobal('api', {
    skills: { listOwnedShares: vi.fn().mockResolvedValue(reconnectRequired) }
  })
  const { result } = renderHook(useOwnedSkillShares)
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.error).toBe('Sign in again to manage shared links.')
})

it('keeps the list when a revoke fails and still shows refresh sign-in guidance', async () => {
  const refresh = Promise.withResolvers<ShareInventory>()
  const result = await renderLoadedShares({
    listOwnedShares: vi.fn().mockResolvedValueOnce(inventory).mockReturnValueOnce(refresh.promise),
    revokeShare: async () => {
      throw new Error('Offline')
    }
  })

  act(() => result.current.refresh())
  await act(() => result.current.revoke(firstShare))
  expect(result.current.shares).toEqual([firstShare, secondShare])
  expect(result.current.error).toBeNull()

  await act(async () => refresh.resolve(reconnectRequired))
  expect(result.current.error).toBe('Sign in again to manage shared links.')
})

it('keeps sign-in guidance when a revoke fails after the refresh needs reconnection', async () => {
  const revoke = Promise.withResolvers<SkillCloudOperation<void>>()
  const result = await renderLoadedShares({
    listOwnedShares: vi
      .fn()
      .mockResolvedValueOnce(inventory)
      .mockResolvedValueOnce(reconnectRequired),
    revokeShare: () => revoke.promise
  })

  await act(async () => {
    void result.current.revoke(firstShare)
    result.current.refresh()
  })
  expect(result.current.error).toBe('Sign in again to manage shared links.')

  await act(async () => revoke.reject(new Error('Offline')))
  expect(result.current.busyShareIds).toEqual(new Set())
  expect(result.current.error).toBe('Sign in again to manage shared links.')
})

it.each(['refresh', 'revoke'] as const)(
  'keeps a failed post-delete refresh visible when the %s settles first',
  async (firstToSettle) => {
    const postDeleteRefresh = Promise.withResolvers<ShareInventory>()
    const retry = Promise.withResolvers<ShareInventory>()
    const revoke = Promise.withResolvers<SkillCloudOperation<void>>()
    const result = await renderLoadedShares({
      listOwnedShares: vi
        .fn()
        .mockResolvedValueOnce(inventory)
        .mockReturnValueOnce(postDeleteRefresh.promise)
        .mockReturnValueOnce(retry.promise),
      revokeShare: () => revoke.promise
    })

    act(() => {
      void result.current.revoke(firstShare)
      result.current.refresh()
    })
    const settle = {
      refresh: async () => postDeleteRefresh.resolve(reconnectRequired),
      revoke: async () => revoke.resolve(revokeSuccess)
    }
    await act(settle[firstToSettle])
    await act(settle[firstToSettle === 'refresh' ? 'revoke' : 'refresh'])

    expect(result.current.shares).toEqual([secondShare])
    const error = result.current.error
    expect(error).not.toBeNull()
    expect(result.current.loading).toBe(false)

    act(() => result.current.refresh())
    expect(result.current.error).toBe(error)
    expect(result.current.loading).toBe(true)
    await act(async () => retry.resolve({ status: 'ok', value: [] }))
    expect(result.current.shares).toEqual([])
    expect(result.current.loading).toBe(false)
    expect(result.current.error).toBeNull()
  }
)

it('keeps pending revokes busy independently and a failed one out of the list error', async () => {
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
  expect(result.current.shares).toEqual([firstShare, secondShare])
  expect(result.current.error).toBeNull()

  await act(async () => refresh.reject(new Error('Offline')))
  await act(async () => first.resolve(revokeSuccess))
  expect(result.current.busyShareIds).toEqual(new Set())
  expect(result.current.shares).toEqual([secondShare])
  expect(result.current.error).toBe("Couldn't refresh links")
})
