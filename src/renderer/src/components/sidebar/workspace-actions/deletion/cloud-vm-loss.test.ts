// @vitest-environment happy-dom
// Data loss: deleting a cloud VM's last workspace destroys its disk, with every commit that was never pushed.
import { createElement } from 'react'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { DeleteNestedWorktreesDialog } from './DeleteNestedWorktreesDialog'
import DeleteWorktreeDialog from './DeleteWorktreeDialog'
import { runWorktreeDelete } from './delete-worktree-flow'
import { useLostCloudVms } from './use-lost-cloud-vms'

const vm = vi.hoisted(() => ({ list: vi.fn<() => Promise<unknown>>() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: vm.list
}))

const plan = vi.hoisted((): { paths: string[] } => ({ paths: [] }))
vi.mock('@/store/slices/worktrees/teardown/preview-nested-worktree-removal', () => ({
  previewNestedWorktreeRemoval: async () =>
    plan.paths.map((path) => ({
      path,
      head: 'a',
      branch: 'refs/heads/x',
      isBare: false,
      isMainWorktree: false
    }))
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

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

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

async function deleteWithQuestionOff(
  expectedHostId: 'runtime:vm-1' | 'runtime:vm-2' = HOST
): Promise<'asked' | 'deleted'> {
  await useAppStore.getState().refreshEphemeralVmRuntimes()
  runWorktreeDelete(LAST, { expectedHostId })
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
  await waitFor(() => expect([...result.current.lost]).toEqual([HOST]))
})

it('does not warn while the VM names another workspace this window has not listed', async () => {
  vm.list.mockResolvedValue({ worktrees: [MAIN, { id: LAST }, { id: 'shop::/w/from-phone' }] })
  expect(await deleteWithQuestionOff()).toBe('deleted')
  const { result } = renderHook(() => useLostCloudVms(targets, true))
  await waitFor(() => expect(result.current.checking).toBe(false))
  expect([...result.current.lost]).toEqual([])
})

it('does not warn when the recipe has no destroy step or switches it off', async () => {
  vm.list.mockResolvedValue({ worktrees: [MAIN, { id: LAST }] })
  for (const recipe of [{ destroy: undefined }, { destroyDisabled: true }]) {
    vi.stubGlobal('api', { ephemeralVm: { listRuntimes: async () => [record(recipe)] } })
    removed = []
    expect(await deleteWithQuestionOff()).toBe('deleted')
    expect(renderHook(() => useLostCloudVms(targets, true)).result.current).toMatchObject({
      atRisk: [],
      checking: false
    })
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

it('asks about either of two VMs that share a workspace id', async () => {
  vm.list.mockResolvedValue({ worktrees: [MAIN, { id: LAST }] })
  const records = ['vm-2', 'vm-1'].map((id) => ({ ...record(), id, runtimeEnvironmentId: id }))
  vi.stubGlobal('api', { ephemeralVm: { listRuntimes: async () => records } })
  useAppStore.setState({
    worktreesByRepo: {
      shop: (['runtime:vm-1', 'runtime:vm-2'] as const).map((hostId) =>
        makeWorktree({ id: LAST, repoId: 'shop', hostId })
      )
    }
  })
  for (const hostId of ['runtime:vm-2', HOST] as const) {
    useAppStore.setState({ activeModal: 'none' })
    expect(await deleteWithQuestionOff(hostId)).toBe('asked')
  }
})

it('warns when a nested delete empties the VM, also of a worktree Orca does not list', async () => {
  plan.paths = ['/w/last/nested', '/w/last']
  vm.list.mockResolvedValue({
    worktrees: [MAIN, { id: LAST }, { id: 'shop::/w/last/nested' }]
  })
  await useAppStore.getState().refreshEphemeralVmRuntimes()
  const target = { id: LAST, executionHostId: HOST, checkoutId: null } as const
  render(
    createElement(DeleteNestedWorktreesDialog, {
      target,
      worktreeName: 'last',
      dismissToast: () => {}
    })
  )
  fireEvent.click(screen.getByRole('button'))
  const loss = await screen.findByText(/^A cloud VM is deleted too/)
  await waitFor(() => expect(loss.className).not.toContain('invisible'))
})

it('names no loss and holds Delete until the VM answers, then warns after 2 seconds', async () => {
  vm.list.mockReturnValue(new Promise(() => {}))
  await useAppStore.getState().refreshEphemeralVmRuntimes()
  useAppStore.setState({ settings: getDefaultSettings('/home/me') })
  render(createElement(DeleteWorktreeDialog))
  vi.useFakeTimers()
  act(() => runWorktreeDelete(LAST))
  const deleteButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' })
  const loss = screen.getByText(/and its cloud VM/)
  expect(loss.className).toContain('invisible')
  expect(screen.getByText(/^Deletes this workspace from disk/).className).toContain('invisible')
  expect(deleteButton.disabled).toBe(true)
  await act(() => vi.advanceTimersByTimeAsync(2_000))
  expect(loss.className).not.toContain('invisible')
  expect(deleteButton.disabled).toBe(false)
})
