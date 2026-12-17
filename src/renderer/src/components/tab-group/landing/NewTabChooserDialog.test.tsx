// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import NewTabChooserDialog from './NewTabChooserDialog'
import { SplitPaneLanding } from './SplitPaneLanding'

vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: vi.fn(() => false)
}))
vi.mock('@/runtime/files/search/runtime-file-search-client', () => ({
  listRuntimeFiles: async () => ['math.ts', 'caf\u00e9.ts'],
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
  const composer = screen.getByLabelText('composer')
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

it('drops a pending file pick once its chooser is gone', async () => {
  const { user, open } = launch()
  const stat = Promise.withResolvers<Awaited<ReturnType<typeof statUserOpenedPath>>>()
  vi.mocked(statUserOpenedPath).mockReturnValueOnce(stat.promise)
  await user.type(screen.getByRole('combobox'), 'math')
  await user.click(await screen.findByText('math.ts'))
  act(() => state().closeModal())
  open()
  await act(async () => stat.resolve({ isDirectory: false, escapesWorktree: false }))
  expect(state().openFiles).toEqual([])
  expect(state().activeModal).toBe('new-tab-chooser')
})

it('drops a pending default agent once a later pick lands', async () => {
  const detection = Promise.withResolvers<string[]>()
  const detectAgents = vi.fn(() => detection.promise)
  Object.assign(window.api.preflight, { detectAgents })
  const { user } = launch()
  await user.click(screen.getByText('New Agent'))
  await user.click(screen.getByText('Terminal'))
  await waitFor(() => expect(state().activeModal).toBe('none'))
  const tabs = state().unifiedTabsByWorktree[worktreeId]?.map((tab) => tab.id)
  await act(async () => detection.resolve(['claude']))
  expect(detectAgents).toHaveBeenCalled()
  expect(tabs).toHaveLength(1)
  expect(state().unifiedTabsByWorktree[worktreeId]?.map((tab) => tab.id)).toEqual(tabs)
})

it('moves focus into the editor when the picked file is already active', async () => {
  const groupId = state().ensureWorktreeRootGroup(worktreeId)
  await state().openFile(file, { targetGroupId: groupId })
  const tabId = state().getActiveTab(worktreeId)?.id
  render(
    <div data-editor-park-scope={tabId}>
      <div className="monaco-editor">
        <div className="native-edit-context" data-testid="editor" tabIndex={0} />
        <textarea className="ime-text-area" aria-label="ime" tabIndex={-1} readOnly />
      </div>
    </div>
  )
  const { user } = launch()
  await user.type(screen.getByRole('combobox'), 'math')
  await user.click(await screen.findByText('math.ts'))
  await waitFor(() => expect(state().activeModal).toBe('none'))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('editor')))
})

it('keeps a pending file pick when an unrelated tab lands first', async () => {
  const { user, groupId } = launch()
  const stat = Promise.withResolvers<Awaited<ReturnType<typeof statUserOpenedPath>>>()
  vi.mocked(statUserOpenedPath).mockReturnValueOnce(stat.promise)
  await user.type(screen.getByRole('combobox'), 'math')
  await user.click(await screen.findByText('math.ts'))
  act(() => void state().createUnifiedTab(worktreeId, 'terminal', { targetGroupId: groupId }))
  expect(state().activeModal).toBe('none')
  await act(async () => stat.resolve({ isDirectory: false, escapesWorktree: false }))
  expect(state().getActiveTab(worktreeId)).toMatchObject({ groupId, contentType: 'editor' })
})

it('drops a pending file pick for good once a newer chooser opened', async () => {
  const { user, groupId, open } = launch()
  const stat = Promise.withResolvers<Awaited<ReturnType<typeof statUserOpenedPath>>>()
  vi.mocked(statUserOpenedPath).mockReturnValueOnce(stat.promise)
  await user.type(screen.getByRole('combobox'), 'math')
  await user.click(await screen.findByText('math.ts'))
  act(() => void state().createUnifiedTab(worktreeId, 'terminal', { targetGroupId: groupId }))
  open()
  act(() => state().closeModal())
  await act(async () => stat.resolve({ isDirectory: false, escapesWorktree: false }))
  expect(state().openFiles).toEqual([])
})

it('reveals a line only in the chooser group when another pane shows the file', async () => {
  const groupId = state().ensureWorktreeRootGroup(worktreeId)
  const terminal = state().createUnifiedTab(worktreeId, 'terminal', { targetGroupId: groupId })
  const otherGroupId = state().createEmptySplitGroup(worktreeId, groupId, 'right')!
  await state().openFile(file, { targetGroupId: otherGroupId })
  state().activateTab(terminal.id)
  const { user } = launch()
  await user.type(screen.getByRole('combobox'), 'math:7')
  await user.click(await screen.findByText('math.ts'))
  await waitFor(() => expect(state().pendingEditorReveal).toMatchObject({ line: 7 }))
  const active = state().getActiveTab(worktreeId)
  expect(active?.groupId).toBe(groupId)
  expect(state().pendingEditorReveal?.viewStateId).toBe(active?.id)
})

it('holds a line reveal until main draws the tab in the chooser group', async () => {
  const groupId = state().ensureWorktreeRootGroup(worktreeId)
  const terminal = state().createUnifiedTab(worktreeId, 'terminal', { targetGroupId: groupId })
  const otherGroupId = state().createEmptySplitGroup(worktreeId, groupId, 'right')!
  await state().openFile(file, { targetGroupId: otherGroupId })
  state().activateTab(terminal.id)
  const { user } = launch()
  let drawTab = (): void => {}
  vi.mocked(sendLayoutApply).mockImplementationOnce((_state, _worktreeId, _command, handlers) => {
    drawTab = handlers.asToday
    return true
  })
  const reveals: unknown[] = []
  const stop = useAppStore.subscribe(({ pendingEditorReveal }) => {
    if (pendingEditorReveal) {
      reveals.push(pendingEditorReveal.viewStateId)
    }
  })
  await user.type(screen.getByRole('combobox'), 'math:7')
  await user.click(await screen.findByText('math.ts'))
  await waitFor(() => expect(sendLayoutApply).toHaveReturnedWith(true))
  await act(async () => {
    for (let frame = 0; frame < 4; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  })
  expect(reveals).toEqual([])
  act(() => drawTab())
  await waitFor(() => expect(state().pendingEditorReveal).toMatchObject({ line: 7 }))
  stop()
  const active = state().getActiveTab(worktreeId)
  expect(active?.groupId).toBe(groupId)
  expect(new Set(reveals)).toEqual(new Set([active?.id]))
})

/** An open file whose other Unicode spelling makes the store check file identity before opening. */
async function openDecomposedSpelling(stat: () => Promise<{ fileIdentity: string }>) {
  Object.assign(window.api, {
    platform: { get: () => ({ platform: 'darwin' }) },
    fs: { stat }
  })
  const groupId = state().ensureWorktreeRootGroup(worktreeId)
  const relativePath = 'cafe\u0301.ts'
  await state().openFile({ ...file, filePath: `/repo/${relativePath}`, relativePath })
  return state().createUnifiedTab(worktreeId, 'terminal', { targetGroupId: groupId })
}

it('still reveals the line of a file whose identity check delays the open', async () => {
  await openDecomposedSpelling(async () => ({ fileIdentity: '1:1' }))
  const { user } = launch()
  await user.type(screen.getByRole('combobox'), 'caf:7')
  await user.click(await screen.findByText('caf\u00e9.ts'))
  await waitFor(() => expect(state().activeModal).toBe('none'))
  expect(state().openFiles).toHaveLength(1)
  await waitFor(() => expect(state().pendingEditorReveal).toMatchObject({ line: 7 }))
})

it('drops a file pick dismissed during its identity check', async () => {
  const identity = Promise.withResolvers<{ fileIdentity: string }>()
  const stat = vi.fn(() => identity.promise)
  const terminal = await openDecomposedSpelling(stat)
  const { user, open } = launch()
  await user.type(screen.getByRole('combobox'), 'caf')
  await user.click(await screen.findByText('caf\u00e9.ts'))
  await waitFor(() => expect(stat).toHaveBeenCalled())
  act(() => state().closeModal())
  open()
  await act(async () => identity.resolve({ fileIdentity: '1:1' }))
  expect(state().activeModal).toBe('new-tab-chooser')
  expect(state().getActiveTab(worktreeId)?.id).toBe(terminal.id)
})
