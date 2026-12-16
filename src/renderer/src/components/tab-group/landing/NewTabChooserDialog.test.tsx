// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import NewTabChooserDialog from './NewTabChooserDialog'
import { SplitPaneLanding } from './SplitPaneLanding'

vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: () => false
}))
vi.mock('@/runtime/files/search/runtime-file-search-client', () => ({
  listRuntimeFiles: async () => ['math.ts'],
  cancelRuntimeFileList: () => {}
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: vi.fn() }))

const state = useAppStore.getState
const worktreeId = 'repo::/repo'
const file = {
  filePath: '/repo/math.ts',
  relativePath: 'math.ts',
  worktreeId,
  language: 'typescript',
  mode: 'edit'
} as const
beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: {}, preflight: { detectAgents: async () => [] } }
  })
  setLocalRuntimeCapabilitiesForTests(['emulator.opening-preferences.v1'])
  vi.mocked(statUserOpenedPath).mockResolvedValue({ isDirectory: false, escapesWorktree: false })
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeTabType: 'agent-session',
    repos: [
      {
        id: 'repo',
        executionHostId: 'local',
        path: '/repo',
        displayName: 'repo',
        badgeColor: '#000000',
        addedAt: 0
      }
    ],
    worktreesByRepo: {
      repo: [makeWorktree({ id: worktreeId, repoId: 'repo', hostId: 'local', path: '/repo' })]
    }
  })
})
afterEach(() => {
  cleanup()
  setLocalRuntimeCapabilitiesForTests(null)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function launch() {
  const user = userEvent.setup()
  const groupId = state().ensureWorktreeRootGroup(worktreeId)
  render(
    <TooltipProvider>
      <textarea aria-label="composer" />
      <NewTabChooserDialog />
    </TooltipProvider>
  )
  const composer = screen.getByRole('textbox')
  composer.focus()
  const open = () => act(() => state().openModal('new-tab-chooser', { worktreeId, groupId }))
  open()
  return { user, composer, groupId, open }
}

it('returns ownership to the composer on dismissal', async () => {
  const { user, composer } = launch()
  expect(document.activeElement).toBe(screen.getByRole('combobox'))
  await user.keyboard('{Escape}')
  await waitFor(() => expect(document.activeElement).toBe(composer))
})

it('commits an unchanged editor selection only after a successful open', async () => {
  state().ensureWorktreeRootGroup(worktreeId)
  await state().openFile(file)
  const { user, composer } = launch()
  await user.type(screen.getByRole('combobox'), 'math')
  const result = await screen.findByText('math.ts')
  vi.mocked(statUserOpenedPath).mockRejectedValueOnce(new Error('missing'))
  await user.click(result)
  expect(state().activeModal).toBe('new-tab-chooser')
  await user.click(result)
  await waitFor(() => expect(state().activeModal).toBe('none'))
  expect(document.activeElement).not.toBe(composer)
})

it('does not dismiss a replacement chooser when a previous selection finishes', async () => {
  state().ensureWorktreeRootGroup(worktreeId)
  await state().openFile(file)
  const { user, open } = launch()
  const stat = Promise.withResolvers<Awaited<ReturnType<typeof statUserOpenedPath>>>()
  vi.mocked(statUserOpenedPath).mockReturnValueOnce(stat.promise)
  await user.type(screen.getByRole('combobox'), 'math')
  await user.click(await screen.findByText('math.ts'))
  act(() => state().closeModal())
  open()
  await act(async () => stat.resolve({ isDirectory: false, escapesWorktree: false }))
  expect(state().activeModal).toBe('new-tab-chooser')
})

it('keeps a new file beside the invoking terminal with an editor visible elsewhere', async () => {
  const groupId = state().ensureWorktreeRootGroup(worktreeId)
  const terminal = state().createUnifiedTab(worktreeId, 'terminal', { targetGroupId: groupId })
  state().createUnifiedTabInSplit(worktreeId, 'editor', {
    sourceGroupId: groupId,
    splitDirection: 'right'
  })
  state().activateTab(terminal.id)
  const { user } = launch()
  await user.type(screen.getByRole('combobox'), 'math')
  await user.click(await screen.findByText('math.ts'))
  await waitFor(() => expect(state().activeModal).toBe('none'))
  expect(state().getActiveTab(worktreeId)).toMatchObject({ groupId, contentType: 'editor' })
})

it('creates the emulator in the captured group without returning focus to chat', async () => {
  const { user, groupId, composer } = launch()
  await user.click(screen.getByText('Mobile emulator'))
  await waitFor(() => expect(state().activeModal).toBe('none'))
  expect(state().getActiveTab(worktreeId)).toMatchObject({ groupId, contentType: 'simulator' })
  expect(document.activeElement).not.toBe(composer)
  expect(state().groupsByWorktree[worktreeId]).toHaveLength(1)
})

it('keeps split placement and reuses the active emulator across groups', async () => {
  const groupId = state().ensureWorktreeRootGroup(worktreeId)
  const split = render(
    <TooltipProvider>
      <SplitPaneLanding
        worktreeId={worktreeId}
        groupId={groupId}
        autoFocus
        onClosePane={undefined}
      />
    </TooltipProvider>
  )
  await userEvent.setup().click(screen.getByText('Mobile emulator'))
  expect(state().groupsByWorktree[worktreeId]).toHaveLength(2)
  const emulator = state().getActiveTab(worktreeId)
  expect(emulator?.contentType).toBe('simulator')
  expect(emulator?.groupId).not.toBe(groupId)
  split.unmount()
  state().focusGroup(worktreeId, groupId)
  const { user } = launch()
  await user.click(screen.getByText('Mobile emulator'))
  expect(state().activeModal).toBe('none')
  expect(state().getActiveTab(worktreeId)?.id).toBe(emulator?.id)
})
