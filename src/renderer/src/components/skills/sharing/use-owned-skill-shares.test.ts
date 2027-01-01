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
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  SkillCloudOperation,
  SkillCloudOwnedShare
} from '#shared/skills/sharing/skill-cloud-contract'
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
const siblingShare: SkillCloudOwnedShare = {
  ...firstShare,
  id: 'sibling',
  url: 'https://example.com/sibling'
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
const siblingInventory: ShareInventory = {
  status: 'ok',
  value: [firstShare, siblingShare, secondShare]
}

async function renderLoadedShares(
  skills: Pick<Window['api']['skills'], 'listOwnedShares' | 'revokeShare'>
) {
  vi.stubGlobal('api', { skills })
  const { result } = renderHook(useOwnedSkillShares)
  await waitFor(() => expect(result.current.shares).toEqual([firstShare, secondShare]))
  return result
}

function renderSharedLinks(): void {
  function SharedLinks() {
    const shares = useOwnedSkillShares()
    return createElement(SkillSharedLinksView, { query: '', shares })
  }
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(ConfirmationDialogProvider, null, createElement(SharedLinks))
    )
  )
}

async function confirmDelete(menu: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete from the Cloud' }))
  const confirm = await screen.findByRole('button', { name: 'Delete with all links' })
  await act(async () => fireEvent.click(confirm))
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
  renderSharedLinks()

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

it('keeps a deleted package out when a refresh from before the delete answers last', async () => {
  const olderRefresh = Promise.withResolvers<ShareInventory>()
  const refresh = Promise.withResolvers<ShareInventory>()
  vi.stubGlobal('api', {
    skills: {
      listOwnedShares: vi
        .fn()
        .mockResolvedValueOnce(siblingInventory)
        .mockReturnValueOnce(olderRefresh.promise)
        .mockReturnValueOnce(refresh.promise)
    }
  })
  const { result } = renderHook(useOwnedSkillShares)
  await waitFor(() => expect(result.current.shares).toHaveLength(3))

  act(() => result.current.refresh())
  act(() => result.current.packageDeleted('skills'))
  // The other package has the same name and must stay.
  expect(result.current.shares).toEqual([secondShare])

  await act(async () => refresh.resolve({ status: 'ok', value: [secondShare] }))
  await act(async () => olderRefresh.resolve(siblingInventory))
  expect(result.current.shares).toEqual([secondShare])
  expect(result.current.loading).toBe(false)
})

it('keeps every link after a failed delete and drops them once it succeeds', async () => {
  vi.stubGlobal('api', {
    skills: {
      listOwnedShares: vi
        .fn()
        .mockResolvedValueOnce(siblingInventory)
        .mockReturnValueOnce(new Promise(() => {})),
      deletePackage: vi
        .fn()
        .mockResolvedValueOnce(reconnectRequired)
        .mockResolvedValueOnce({ status: 'ok', value: undefined })
    }
  })
  renderSharedLinks()
  await screen.findByText('https://example.com/first')

  const [menu] = screen.getAllByRole('button', { name: 'More actions for Skills' })

  await confirmDelete(menu)
  expect(screen.getByText('https://example.com/first')).toBeTruthy()
  expect(screen.getByText('https://example.com/sibling')).toBeTruthy()

  await confirmDelete(menu)
  expect(screen.queryByText('https://example.com/first')).toBeNull()
  expect(screen.queryByText('https://example.com/sibling')).toBeNull()
  expect(screen.getByText('https://example.com/second')).toBeTruthy()
})

it('keeps a package blocked after Retry while its delete is in flight', async () => {
  const deletion = Promise.withResolvers<SkillCloudOperation<void>>()
  vi.stubGlobal('api', {
    skills: {
      listOwnedShares: async () => siblingInventory,
      deletePackage: () => deletion.promise,
      revokeShare: async () => reconnectRequired
    }
  })
  renderSharedLinks()
  const unshareButtons = () => screen.getAllByLabelText('Unshare', { selector: 'button' })
  const blockedRows = () => unshareButtons().map((button) => button.getAttribute('aria-disabled'))
  const [menu] = await screen.findAllByRole('button', { name: 'More actions for Skills' })
  await confirmDelete(menu)
  fireEvent.click(unshareButtons()[2])
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm unshare' }))

  fireEvent.click(await screen.findByText('Retry'))
  await screen.findByText('https://example.com/first')
  expect(blockedRows()).toEqual(['true', 'true', 'false'])

  await act(async () => deletion.resolve(reconnectRequired))
  expect(blockedRows()).toEqual(['false', 'false', 'false'])
})

it('keeps sign-in guidance when a refresh needs reconnection', async () => {
  vi.stubGlobal('api', {
    skills: { listOwnedShares: vi.fn().mockResolvedValue(reconnectRequired) }
  })
  const { result } = renderHook(useOwnedSkillShares)
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.error).toBe('Sign in again to manage shared links.')
})

it('shows sign-in guidance over a revoke error from the same refresh', async () => {
  const refresh = Promise.withResolvers<ShareInventory>()
  const result = await renderLoadedShares({
    listOwnedShares: vi.fn().mockResolvedValueOnce(inventory).mockReturnValueOnce(refresh.promise),
    revokeShare: async () => {
      throw new Error('Offline')
    }
  })

  act(() => result.current.refresh())
  await act(() => result.current.revoke(firstShare))
  expect(result.current.error).toBe('Orca could not revoke this link.')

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
