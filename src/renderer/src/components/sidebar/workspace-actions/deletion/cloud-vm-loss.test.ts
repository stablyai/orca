// @vitest-environment happy-dom
// Data loss: deleting a cloud VM's last workspace destroys its disk, with every commit that was never pushed.
import { createElement } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { RepositoryRemoveProjectSection } from '@/components/settings/repository/RepositoryRemoveProjectSection'
import { useWorkspaceSpaceManagerPanel } from '@/components/status-bar/workspace-storage/manager/use-workspace-space-manager-panel'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { useLostCloudVms } from './cloud-vm-loss'
import { DeleteNestedWorktreesDialog } from './DeleteNestedWorktreesDialog'
import DeleteWorktreeDialog from './DeleteWorktreeDialog'
import { ProjectGroupDeleteDialog } from '../../worktree-list/rows/ProjectGroupDeleteDialog'
import { useProjectGroupDialogs } from '../../worktree-list/rows/use-project-group-dialogs'
import { runWorktreeDelete } from './delete-worktree-flow'
import { runWorktreeDeleteWithToast } from './run-worktree-delete-with-toast'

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

const refusal = vi.hoisted(
  (): { buttons?: { onDeleteAnyway: () => void; onForceDelete: () => void } } => ({})
)
vi.mock('./load-delete-worktree-failure-toast', () => ({
  showLazyDeleteWorktreeFailureToast: async (buttons: typeof refusal.buttons) => {
    refusal.buttons = buttons
  }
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
  cleanup()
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

const VM_REPO = {
  id: 'shop',
  path: '/w/shop',
  displayName: 'storefront',
  badgeColor: '#000000',
  addedAt: 0,
  executionHostId: HOST,
  projectGroupId: 'group'
} as const
const VM_GROUP = {
  id: 'group',
  name: 'Shops',
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  executionHostId: HOST,
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
} as const
const PROJECT_LOSS =
  /^This removes storefront from Orca and deletes its cloud VM\. Anything you haven’t pushed will be lost\.$/

async function loadVmProject(): Promise<void> {
  const server = publicRuntimeEnvironment({
    id: 'vm-1',
    orcadDeployment: {
      sshTargetId: 'runtime-ssh-1',
      sshTargetGeneration: 1,
      localPort: 1,
      remotePort: 2
    }
  })
  useAppStore.setState({
    repos: [VM_REPO],
    projectGroups: [VM_GROUP],
    runtimeEnvironments: [server]
  })
  await useAppStore.getState().refreshEphemeralVmRuntimes()
}

it('says in Settings that removing the project deletes its cloud VM', async () => {
  await loadVmProject()
  const setup = {
    id: 'setup',
    projectId: 'project',
    hostId: HOST,
    repoId: 'shop',
    path: '/w/shop',
    displayName: 'storefront',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 0,
    updatedAt: 0
  } as const
  render(
    createElement(RepositoryRemoveProjectSection, {
      repo: VM_REPO,
      setups: [setup],
      removalScope: 'project',
      searchEntry: { title: 'Remove project', description: '', keywords: [] },
      forceVisible: true,
      removeProject: () => {}
    })
  )
  fireEvent.click(screen.getByRole('button', { name: 'Remove…' }))
  const question = await screen.findByRole('dialog')
  expect(question.textContent).toContain('deletes its cloud VM. Anything you haven’t pushed')
})

it('says that deleting a group with its projects deletes their cloud VM', async () => {
  await loadVmProject()
  const GroupQuestion = () => {
    const dialogs = useProjectGroupDialogs({
      repos: [VM_REPO],
      repoMap: new Map([['shop', VM_REPO]]),
      projectGroups: [VM_GROUP]
    })
    return createElement(
      'div',
      null,
      createElement(
        'button',
        { onClick: () => dialogs.handleDeleteProjectGroup(VM_GROUP.id, VM_GROUP.name, HOST) },
        'open'
      ),
      createElement(ProjectGroupDeleteDialog, {
        open: dialogs.deleteDialog !== null,
        groupName: 'Shops',
        projectCount: dialogs.deleteProjectCount,
        projectNames: dialogs.deleteProjectNames,
        touchesRecipeVm: dialogs.deleteTouchesRecipeVm,
        cloudVmProjectNames: dialogs.deleteCloudVmProjectNames,
        removeContainedProjects: true,
        onRemoveContainedProjectsChange: () => {},
        onOpenChange: () => {},
        onConfirm: () => {}
      })
    )
  }
  render(createElement(GroupQuestion))
  fireEvent.click(screen.getByRole('button', { name: 'open' }))
  await screen.findByText(PROJECT_LOSS)
})

it.each(['onDeleteAnyway', 'onForceDelete', 'the Space panel'] as const)(
  'asks before %s destroys a VM that the answered question did not name',
  async (button) => {
    useAppStore.setState({ settings: getDefaultSettings('/home/me') })
    const id = `shop::/w/${button}`
    useAppStore.setState({
      worktreesByRepo: { shop: [makeWorktree({ id, repoId: 'shop', hostId: HOST })] }
    })
    vi.stubGlobal('api', {
      ephemeralVm: { listRuntimes: async () => [{ ...record(), workspaceId: id }] }
    })
    await useAppStore.getState().refreshEphemeralVmRuntimes()
    vm.list.mockResolvedValue({ worktrees: [MAIN, { id }] })
    const removal = useAppStore.getState().removeWorktree
    useAppStore.setState({ removeWorktree: async () => ({ ok: false, error: 'refused' }) })
    await runWorktreeDeleteWithToast({ id, executionHostId: HOST, checkoutId: null }, 'last')
    useAppStore.setState({ removeWorktree: removal })
    render(createElement(DeleteWorktreeDialog))
    const panel = renderHook(() => useWorkspaceSpaceManagerPanel()).result.current
    const press = async (): Promise<void> => {
      if (button !== 'the Space panel') {
        refusal.buttons?.[button]()
        return
      }
      await panel.forceDeleteWorktree({
        worktreeId: id,
        executionHostId: HOST,
        repoId: 'shop',
        repoDisplayName: 'shop',
        repoPath: '/w/shop',
        displayName: 'last',
        path: '/w/last',
        branch: 'x',
        isMainWorktree: false,
        isRemote: true,
        isSparse: false,
        canDelete: true,
        lastActivityAt: 0,
        status: 'ok',
        error: null,
        scannedAt: 0,
        sizeBytes: 0,
        reclaimableBytes: 0,
        skippedEntryCount: 0,
        topLevelItems: [],
        omittedTopLevelItemCount: 0,
        omittedTopLevelSizeBytes: 0
      })
    }
    await act(press)
    const question = await screen.findByRole('dialog')
    expect(question.textContent).toContain('and its cloud VM')
    expect(removed).toEqual([])
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(removed).toEqual([id]))
    // That question named the VM, so the button deletes at once the next time.
    await act(press)
    await waitFor(() => expect(removed).toEqual([id, id]))
  }
)

it('warns in place of deleting when the other workspace went while the question was open', async () => {
  vm.list.mockResolvedValue({ worktrees: [MAIN, { id: LAST }, { id: 'shop::/w/other' }] })
  await useAppStore.getState().refreshEphemeralVmRuntimes()
  useAppStore.setState({ settings: getDefaultSettings('/home/me') })
  render(createElement(DeleteWorktreeDialog))
  act(() => runWorktreeDelete(LAST))
  const deleteButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' })
  const loss = screen.getByText(/and its cloud VM/)
  await waitFor(() => expect(deleteButton.disabled).toBe(false))
  expect(loss.className).toContain('invisible')

  vm.list.mockResolvedValue({ worktrees: [MAIN, { id: LAST }] })
  fireEvent.click(deleteButton)
  await waitFor(() => expect(loss.className).not.toContain('invisible'))
  expect(removed).toEqual([])
  fireEvent.click(deleteButton)
  await waitFor(() => expect(removed).toEqual([LAST]))
})

it('deletes a workspace without a cloud VM at the press, and asks no VM', async () => {
  vi.stubGlobal('api', { ephemeralVm: { listRuntimes: async () => [] } })
  await useAppStore.getState().refreshEphemeralVmRuntimes()
  useAppStore.setState({ settings: getDefaultSettings('/home/me') })
  vm.list.mockClear()
  render(createElement(DeleteWorktreeDialog))
  act(() => runWorktreeDelete(LAST))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(useAppStore.getState().activeModal).toBe('none')
  await waitFor(() => expect(removed).toEqual([LAST]))
  expect(vm.list.mock.calls.flat()).not.toContain('worktree.list')
})
