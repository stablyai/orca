import { describe, expect, it, vi } from 'vitest'
import { removeSshHostAndWorkspaces, type SshHostRemovalApi } from './ssh-host-removal'

const MANAGED_HOST_REFUSAL = new Error('Orca runs on this host.')
const never = (): boolean => false

function fakeApi(overrides: Partial<SshHostRemovalApi> = {}): SshHostRemovalApi {
  return {
    checkRemoveTarget: vi.fn(async () => undefined),
    removeTarget: vi.fn(async () => undefined),
    ...overrides
  }
}

describe('removeSshHostAndWorkspaces', () => {
  it('forgets no workspace when main refuses a managed server host', async () => {
    const api = fakeApi({
      checkRemoveTarget: async () => ({
        refused: { code: 'ssh-remove-managed-active', requiredActions: ['stop', 'forget'] }
      })
    })
    const clearWorkspaces = vi.fn(async () => ({ failedIds: [] }))

    await expect(
      removeSshHostAndWorkspaces({ targetId: 'ssh-1', clearWorkspaces, isCancelled: never, api })
    ).rejects.toMatchObject({ code: 'ssh-remove-managed-active' })
    expect(clearWorkspaces).not.toHaveBeenCalled()
    expect(api.removeTarget).not.toHaveBeenCalled()
  })

  it('asks main first, then forgets workspaces, then removes the host', async () => {
    const order: string[] = []
    const api = fakeApi({
      checkRemoveTarget: vi.fn(async () => {
        order.push('check')
      }),
      removeTarget: vi.fn(async () => {
        order.push('remove')
      })
    })
    const clearWorkspaces = vi.fn(async () => {
      order.push('clear')
      return { failedIds: [] }
    })

    await expect(
      removeSshHostAndWorkspaces({ targetId: 'ssh-1', clearWorkspaces, isCancelled: never, api })
    ).resolves.toEqual({ removed: true })
    expect(order).toEqual(['check', 'clear', 'remove'])
    expect(api.checkRemoveTarget).toHaveBeenCalledWith({ id: 'ssh-1' })
  })

  it('keeps the host when a workspace cannot be forgotten', async () => {
    const api = fakeApi()

    await expect(
      removeSshHostAndWorkspaces({
        targetId: 'ssh-1',
        isCancelled: never,
        clearWorkspaces: async () => ({ failedIds: ['wt-1'] }),
        api
      })
    ).resolves.toEqual({ removed: false, failedIds: ['wt-1'] })
    expect(api.removeTarget).not.toHaveBeenCalled()
  })

  it('surfaces a refusal at delete after cleanup, for a host claimed in between', async () => {
    const order: string[] = []
    const api = fakeApi({
      removeTarget: async () => {
        order.push('remove')
        return {
          refused: { code: 'ssh-remove-managed-active', requiredActions: ['stop', 'forget'] }
        }
      }
    })

    // The dialog shows this as an error toast; the host stays and can be retried.
    await expect(
      removeSshHostAndWorkspaces({
        targetId: 'ssh-1',
        isCancelled: never,
        clearWorkspaces: async () => {
          order.push('clear')
          return { failedIds: [] }
        },
        api
      })
    ).rejects.toMatchObject({ code: 'ssh-remove-managed-active' })
    expect(order).toEqual(['clear', 'remove'])
  })

  it('removes a host without asking first when its workspaces stay', async () => {
    const api = fakeApi()

    await removeSshHostAndWorkspaces({
      targetId: 'ssh-1',
      clearWorkspaces: null,
      isCancelled: never,
      api
    })
    expect(api.checkRemoveTarget).not.toHaveBeenCalled()
    expect(api.removeTarget).toHaveBeenCalledWith({ id: 'ssh-1' })
  })

  it('forgets nothing when the dialog closed while main was checking', async () => {
    let finishCheck!: () => void
    const api = fakeApi({
      checkRemoveTarget: vi.fn(() => new Promise<void>((resolve) => (finishCheck = resolve)))
    })
    const clearWorkspaces = vi.fn(async () => ({ failedIds: [] }))
    let closed = false

    const removal = removeSshHostAndWorkspaces({
      targetId: 'ssh-1',
      clearWorkspaces,
      isCancelled: () => closed,
      api
    })
    closed = true
    finishCheck()

    await expect(removal).resolves.toEqual({ removed: false, cancelled: true })
    expect(clearWorkspaces).not.toHaveBeenCalled()
    expect(api.removeTarget).not.toHaveBeenCalled()
  })

  it('stays silent about a refusal that arrives after the dialog closed', async () => {
    let refuse!: () => void
    const api = fakeApi({
      checkRemoveTarget: vi.fn(
        () => new Promise<void>((_resolve, reject) => (refuse = () => reject(MANAGED_HOST_REFUSAL)))
      )
    })
    const clearWorkspaces = vi.fn(async () => ({ failedIds: [] }))
    let closed = false

    const removal = removeSshHostAndWorkspaces({
      targetId: 'ssh-1',
      clearWorkspaces,
      isCancelled: () => closed,
      api
    })
    closed = true
    refuse()

    await expect(removal).resolves.toEqual({ removed: false, cancelled: true })
    expect(clearWorkspaces).not.toHaveBeenCalled()
  })
})
