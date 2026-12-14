// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import {
  makeStructuredChatTab,
  makeTabGroup,
  makeUnifiedTab
} from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { FLOATING_TERMINAL_WORKTREE_ID as worktreeId } from '../../../../shared/workspace/identity/floating-workspace-id'
import { FloatingTerminalPanel } from './FloatingTerminalPanel'

vi.mock('@/lib/editor/navigation/language-grammar-registry', () => ({ GRAMMAR_SPECS: [] }))
vi.mock('@/lib/editor/navigation/tree-sitter-runtime', () => ({ findDefinitionsInText: vi.fn() }))
vi.mock('@/lib/editor/monaco/monaco-setup', () => ({ monaco: {} }))
vi.mock('@/components/terminal/workbench/WorkspacePaneOverlayLayers', () => ({
  WorkspacePaneOverlayLayers: () => null
}))
vi.mock('../tab-group/panel/TabGroupHeaderStrip', () => ({ TabGroupHeaderStrip: () => null }))
vi.mock('../editor/loading/editor-panel-file-reads', () => ({
  // Footnotes keep the floating edit tab in rendered preview.
  readEditorPanelFileContent: async () => ({ content: 'A short line.\n\n[^1]: x', isBinary: false })
}))
vi.mock('@/lib/agent-session/messaging/agent-message-send', () => ({
  sendMessageToAgent: async () => ({ status: 'sent' })
}))

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it('saves and delivers floating Markdown notes only in the owning local workspace', async () => {
  const id = 'r::/repo'
  const settings = createGlobalSettingsFixture({
    markdownDefaultViewMode: 'rich',
    markdownReviewToolsEnabled: true,
    pluginSystemEnabled: false
  })
  const file = makeOpenFile({
    id: 'doc',
    worktreeId,
    filePath: '/repo/docs/guide.md',
    relativePath: 'guide.md',
    language: 'markdown',
    runtimeEnvironmentId: null
  })
  const tab = makeUnifiedTab({ id: file.id, worktreeId, groupId: 'g', contentType: 'editor' })
  const group = makeTabGroup({ id: 'g', worktreeId, activeTabId: tab.id, tabOrder: [tab.id] })
  const chat = makeStructuredChatTab({ id: 'chat', entityId: 's', worktreeId: id, label: 'Review' })
  let clipboard = ''
  const writeClipboardText = async (text: string) => {
    clipboard = text
  }
  vi.stubGlobal('api', {
    app: { getFloatingTerminalCwd: async () => '/home' },
    preflight: { detectAgents: async () => [] },
    ui: { writeClipboardText, set: vi.fn() },
    worktrees: { updateMeta: async ({ updates }: { updates: unknown }) => updates }
  })
  useAppStore.setState({
    settings,
    floatingWorkspacePath: '/home',
    openFiles: [file],
    groupsByWorktree: { [worktreeId]: [group] },
    unifiedTabsByWorktree: { [worktreeId]: [tab], [id]: [chat] },
    layoutByWorktree: { [worktreeId]: { type: 'leaf', groupId: group.id } },
    worktreesByRepo: {
      s: [makeWorktree({ id: 's::/repo/docs', repoId: 's', path: '/repo/docs', hostId: 'ssh:x' })],
      r: [makeWorktree({ id, repoId: 'r', path: '/repo', hostId: 'local' })]
    }
  })
  render(
    <TooltipProvider>
      <FloatingTerminalPanel open onOpenChange={() => {}} />
    </TooltipProvider>
  )
  const paragraph = await screen.findByText('A short line.', {}, { timeout: 15_000 })
  const range = document.createRange()
  range.setStart(paragraph.firstChild!, 2)
  range.setEnd(paragraph.firstChild!, 7)
  window.getSelection()!.addRange(range)
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }))
  const draft = screen.getByRole('textbox')
  expect(document.activeElement).toBe(draft)
  fireEvent.change(draft, { target: { value: 'Expand this' } })
  fireEvent.keyDown(draft, { key: 'Enter' })
  await screen.findByText('Expand this')
  expect(useAppStore.getState().getDiffComments(id)).toMatchObject([
    { worktreeId: id, filePath: 'docs/guide.md', selectedText: 'short', body: 'Expand this' }
  ])
  act(() => useAppStore.setState({ settings: { ...settings, markdownReviewToolsEnabled: false } }))
  expect(screen.queryByText('Expand this')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull()
  act(() => useAppStore.setState({ settings }))
  fireEvent.click(screen.getByRole('button', { name: 'Copy note for agent' }))
  expect(clipboard).toContain('> short')
  expect(clipboard).toContain('Expand this')
  const button = screen.getByRole('button', { name: 'Send notes to an agent' })
  fireEvent.pointerDown(button, { button: 0 })
  const send = useAppStore.getState().agentSendPopoverTargetMode
  expect(send?.worktreeId).toBe(id)
  expect(send?.prompt).toBe(clipboard)
  const target = { name: (name: string) => name.includes('Review') }
  fireEvent.click(await screen.findByRole('menuitem', target, { timeout: 5000 }))
  await waitFor(() => expect(useAppStore.getState().getDiffComments(id)).toEqual([]))
})
