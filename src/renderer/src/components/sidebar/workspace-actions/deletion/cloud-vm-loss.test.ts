// @vitest-environment happy-dom
// Data loss: deleting a cloud VM's last workspace destroys its disk, with every commit that was never pushed.
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { runWorktreeDelete } from './delete-worktree-flow'
import { useLostCloudVms } from './use-lost-cloud-vms'

const vm = vi.hoisted(() => ({ list: vi.fn<() => Promise<unknown>>() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: vm.list
}))

const HOST = 'runtime:vm-1'
const LAST = 'shop::/w/last'
const MAIN = { id: 'shop::/w/shop', isMainWorktree: true }
const targets = [{ id: LAST, hostId: HOST }] as const
let removed: string[]

beforeEach(() => {
  removed = []
  vi.stubGlobal('api', { ephemeralVm: { listRuntimes: async () => [record()] } })
  useAppStore.setState({
    activeModal: 'none',
    worktreesByRepo: { shop: [makeWorktree({ id: LAST, repoId: 'shop', hostId: HOST })] },
    settings: { ...getDefaultSettings('/home/me'), skipDeleteWorktreeConfirm: true },
    removeWorktree: async ({ id }) => {
      removed.push(id)
      return { ok: true }
    }
  })
})

afterEach(() => vi.unstubAllGlobals())

function record(
  recipe: Partial<EphemeralVmRuntimeRecord['recipe']> = {}
): EphemeralVmRuntimeRecord {
  return {
    id: 'r1',
    recipeId: 'dev',
    recipe: { id: 'dev', name: 'Dev', create: './create.sh', destroy: './destroy.sh', ...recipe },
    workspaceId: LAST,
    runtimeEnvironmentId: 'vm-1',
    status: 'running',
    cleanupStatus: 'not_started',
    createdAt: 1,
    updatedAt: 1
  }
}

async function deleteWithQuestionOff(): Promise<'asked' | 'deleted'> {
  await useAppStore.getState().refreshEphemeralVmRuntimes()
  runWorktreeDelete(LAST)
  await waitFor(() =>
    expect(removed.length + Number(useAppStore.getState().activeModal !== 'none')).toBe(1)
  )
  return removed.length > 0 ? 'deleted' : 'asked'
}

it("asks about the VM's last workspace, and warns, despite Don't ask again", async () => {
  vm.list.mockResolvedValue({ worktrees: [MAIN, { id: LAST }] })
  expect(await deleteWithQuestionOff()).toBe('asked')
  expect(useAppStore.getState()).toMatchObject({
    activeModal: 'delete-worktree',
    modalData: { allowSkipConfirm: false }
  })
  const { result } = renderHook(() => useLostCloudVms(targets, true))
  await waitFor(() => expect(vm.list).toHaveBeenCalledTimes(2))
  expect([...result.current]).toEqual([HOST])
})

it('does not warn while the VM names another workspace this window has not listed', async () => {
  vm.list.mockResolvedValue({ worktrees: [MAIN, { id: LAST }, { id: 'shop::/w/from-phone' }] })
  expect(await deleteWithQuestionOff()).toBe('deleted')
  const { result } = renderHook(() => useLostCloudVms(targets, true))
  // Until the VM answers, the safe side is to warn.
  expect([...result.current]).toEqual([HOST])
  await waitFor(() => expect([...result.current]).toEqual([]))
})

it('does not warn when the recipe has no destroy step or switches it off', async () => {
  vm.list.mockResolvedValue({ worktrees: [MAIN, { id: LAST }] })
  for (const recipe of [{ destroy: undefined }, { destroyDisabled: true }]) {
    vi.stubGlobal('api', { ephemeralVm: { listRuntimes: async () => [record(recipe)] } })
    removed = []
    expect(await deleteWithQuestionOff()).toBe('deleted')
    expect([...renderHook(() => useLostCloudVms(targets, true)).result.current]).toEqual([])
  }
})

it('warns when the VM cannot say what is left on it', async () => {
  for (const answer of [
    Promise.reject(new Error('VM is asleep')),
    Promise.resolve({ truncated: true, worktrees: [MAIN] })
  ]) {
    answer.catch(() => {})
    vm.list.mockReturnValue(answer)
    useAppStore.setState({ activeModal: 'none' })
    expect(await deleteWithQuestionOff()).toBe('asked')
  }
})
