// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { localizedKeybindingTitle } from '@/components/settings/shortcuts/keybinding-title-copy'
import { EditorFileTabContextMenu } from '@/components/tab-bar/editor-tabs/EditorFileTabContextMenu'
import { formatOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { EditorFileLocationMenuItems } from './header/EditorFileLocationMenuItems'
import { EditorPanelHeaderPath } from './header/EditorPanelHeaderPath'
import { useEditorCopyPathShortcuts } from './use-editor-copy-path-shortcuts'
import { useEditorCopyPathToast } from './use-editor-copy-path-toast'

vi.mock('@/components/tab-bar/pane-actions/tab-move-to-pane-column', () => ({
  canMoveTabToNewPaneColumn: () => false,
  moveTabToNewPaneColumn: vi.fn()
}))

vi.mock('@/components/tab-bar/pane-actions/tab-window-menu-model', () => ({
  useTabWindowMenuModel: () => null
}))

const writeClipboardText = vi.fn<(text: string) => Promise<void>>()
const originalUserAgent = navigator.userAgent

function setUserAgent(value: string): void {
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value
  })
}

function makeFile(overrides: Partial<OpenFile> = {}): OpenFile {
  return {
    id: 'file-1',
    filePath: '/repo/src/index.ts',
    relativePath: 'src/index.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    isDirty: false,
    mode: 'edit',
    ...overrides
  }
}

function dispatchChord(
  target: EventTarget,
  init: {
    key: string
    code: string
    metaKey?: boolean
    ctrlKey?: boolean
    altKey?: boolean
    shiftKey?: boolean
    repeat?: boolean
  }
): { event: KeyboardEvent; stopPropagationSpy: ReturnType<typeof vi.spyOn> } {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init
  })
  const stopPropagationSpy = vi.spyOn(event, 'stopPropagation')
  act(() => {
    target.dispatchEvent(event)
  })
  return { event, stopPropagationSpy }
}

function EditorPaneHarness({
  file,
  groupId = 'group-1',
  isVisible = true,
  ownsCommands = true,
  floating = false,
  showRenameInput = false,
  children
}: {
  file: OpenFile | null
  groupId?: string
  isVisible?: boolean
  ownsCommands?: boolean
  floating?: boolean
  showRenameInput?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  const {
    panelRef,
    setPanelRef,
    copiedPathVisible,
    copiedPathKind,
    handleCopyPath,
    handleCopyRelativePath
  } = useEditorCopyPathToast(file)

  useEditorCopyPathShortcuts({
    activeFile: file,
    panelRef,
    isVisible,
    ownsCommands,
    onCopyPath: () => void handleCopyPath(),
    onCopyRelativePath: () => void handleCopyRelativePath()
  })

  const body = (
    <div data-tab-group-body-id={groupId}>
      <div ref={setPanelRef} data-testid={`panel-${groupId}`}>
        {file ? (
          <EditorPanelHeaderPath
            activeFile={file}
            copiedPathVisible={copiedPathVisible}
            copiedPathKind={copiedPathKind}
            canShowMarkdownPreview={false}
            onCopyPath={() => void handleCopyPath()}
            onCopyRelativePath={() => void handleCopyRelativePath()}
            onOpenMarkdownPreview={() => {}}
          />
        ) : null}
        {showRenameInput ? (
          <input data-editor-header-rename-input="true" data-testid={`rename-${groupId}`} />
        ) : null}
        <button type="button" data-testid={`editor-focus-${groupId}`}>
          editor
        </button>
        {children}
      </div>
    </div>
  )

  return (
    <div {...(floating ? { 'data-floating-terminal-panel': 'true' } : {})}>
      <div data-tab-group-strip-id={groupId}>
        <button type="button" data-testid={`strip-tab-${groupId}`}>
          tab
        </button>
        <input data-testid={`strip-input-${groupId}`} />
      </div>
      {body}
    </div>
  )
}

beforeEach(() => {
  setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
  writeClipboardText.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('api', { ui: { writeClipboardText } })
  useAppStore.setState({
    activeView: 'terminal',
    keybindings: {
      'editor.copyPath': ['Mod+Alt+P'],
      'editor.copyRelativePath': ['Mod+Alt+Shift+C']
    }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setUserAgent(originalUserAgent)
  for (const el of document.body.querySelectorAll('[data-slot="dialog-overlay"]')) {
    el.remove()
  }
})

describe('editor copy path localized titles', () => {
  it('returns localized titles for editor.copyPath and editor.copyRelativePath', () => {
    expect(localizedKeybindingTitle({ id: 'editor.copyPath', title: 'Copy Path' })).toBe(
      'Copy path'
    )
    expect(
      localizedKeybindingTitle({ id: 'editor.copyRelativePath', title: 'Copy Relative Path' })
    ).toBe('Copy relative path')
  })
})

describe('useEditorCopyPathShortcuts and toast integration', () => {
  it('copies formatted absolute path and relative path and updates toast copy', async () => {
    vi.useFakeTimers()
    const file = makeFile()
    const view = render(<EditorPaneHarness file={file} />)
    const editorTarget = view.getByTestId('editor-focus-group-1')

    const copyPathResult = dispatchChord(editorTarget, {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(copyPathResult.event.defaultPrevented).toBe(true)
    expect(copyPathResult.stopPropagationSpy).toHaveBeenCalled()
    expect(writeClipboardText).toHaveBeenCalledWith('/repo/src/index.ts')
    const toast = view.container.querySelector('.editor-header-copy-toast')
    expect(toast?.classList.contains('is-visible')).toBe(true)
    expect(toast?.textContent).toBe('File path copied')

    const copyRelResult = dispatchChord(editorTarget, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      altKey: true,
      shiftKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(copyRelResult.event.defaultPrevented).toBe(true)
    expect(writeClipboardText).toHaveBeenLastCalledWith('src/index.ts')
    expect(toast?.classList.contains('is-visible')).toBe(true)
    expect(toast?.textContent).toBe('Relative path copied')

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(toast?.classList.contains('is-visible')).toBe(false)
  })

  it('formats Windows absolute paths with backslashes for editor.copyPath', async () => {
    setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
    const file = makeFile({
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      filePath: 'C:/repo/src/index.ts',
      relativePath: 'src/index.ts'
    })
    const view = render(<EditorPaneHarness file={file} />)
    const editorTarget = view.getByTestId('editor-focus-group-1')

    dispatchChord(editorTarget, {
      key: 'p',
      code: 'KeyP',
      ctrlKey: true,
      altKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(writeClipboardText).toHaveBeenCalledWith('C:\\repo\\src\\index.ts')
  })

  it('isolates split panes so focused pane B copies pane B and leaves pane A untouched', async () => {
    const fileA = makeFile({
      id: 'file-a',
      filePath: '/repo/src/a.ts',
      relativePath: 'src/a.ts'
    })
    const fileB = makeFile({
      id: 'file-b',
      filePath: '/repo/src/b.ts',
      relativePath: 'src/b.ts'
    })

    const view = render(
      <>
        <EditorPaneHarness file={fileA} groupId="group-a" ownsCommands />
        <EditorPaneHarness file={fileB} groupId="group-b" ownsCommands={false} />
      </>
    )

    dispatchChord(view.getByTestId('editor-focus-group-b'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(writeClipboardText).toHaveBeenCalledTimes(1)
    expect(writeClipboardText).toHaveBeenCalledWith('/repo/src/b.ts')
    const panelAToast = view.getByTestId('panel-group-a').querySelector('.editor-header-copy-toast')
    const panelBToast = view.getByTestId('panel-group-b').querySelector('.editor-header-copy-toast')
    expect(panelAToast?.classList.contains('is-visible')).toBe(false)
    expect(panelBToast?.classList.contains('is-visible')).toBe(true)
  })

  it('honors own tab-strip ownership while ignoring editable inputs inside the strip and honors body fallback', async () => {
    const file = makeFile()
    const view = render(<EditorPaneHarness file={file} groupId="group-1" ownsCommands />)

    const stripTabResult = dispatchChord(view.getByTestId('strip-tab-group-1'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(stripTabResult.event.defaultPrevented).toBe(true)
    expect(writeClipboardText).toHaveBeenCalledTimes(1)

    const stripInputResult = dispatchChord(view.getByTestId('strip-input-group-1'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    expect(stripInputResult.event.defaultPrevented).toBe(false)
    expect(writeClipboardText).toHaveBeenCalledTimes(1)

    const bodyResult = dispatchChord(document.body, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      altKey: true,
      shiftKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(bodyResult.event.defaultPrevented).toBe(true)
    expect(writeClipboardText).toHaveBeenCalledTimes(2)
    expect(writeClipboardText).toHaveBeenLastCalledWith('src/index.ts')

    view.rerender(<EditorPaneHarness file={file} groupId="group-1" ownsCommands={false} />)
    const unownedBodyResult = dispatchChord(document.body, {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    expect(unownedBodyResult.event.defaultPrevented).toBe(false)
    expect(writeClipboardText).toHaveBeenCalledTimes(2)
  })

  it('does not hijack File Explorer, rename input, shortcut recorder, open modals, hidden panes, or non-terminal views', () => {
    const file = makeFile()
    const view = render(
      <>
        <div data-orca-explorer-shell="true">
          <button type="button" data-testid="explorer-row">
            row
          </button>
        </div>
        <div data-shortcut-recorder-active="true">
          <button type="button" data-testid="recorder-btn">
            record
          </button>
        </div>
        <EditorPaneHarness file={file} groupId="group-1" ownsCommands showRenameInput />
      </>
    )

    // File Explorer with shared Mod+Alt+Shift+C chord
    const explorerResult = dispatchChord(view.getByTestId('explorer-row'), {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      altKey: true,
      shiftKey: true
    })
    expect(explorerResult.event.defaultPrevented).toBe(false)

    // Header rename input inside editor panel
    const renameResult = dispatchChord(view.getByTestId('rename-group-1'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    expect(renameResult.event.defaultPrevented).toBe(false)

    // Shortcut recorder active
    const recorderResult = dispatchChord(view.getByTestId('recorder-btn'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    expect(recorderResult.event.defaultPrevented).toBe(false)

    // Open modal overlay
    const overlay = document.createElement('div')
    overlay.setAttribute('data-slot', 'dialog-overlay')
    overlay.setAttribute('data-state', 'open')
    document.body.appendChild(overlay)
    const modalResult = dispatchChord(view.getByTestId('editor-focus-group-1'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    expect(modalResult.event.defaultPrevented).toBe(false)
    overlay.remove()

    // Non-terminal activeView outside floating panel
    act(() => {
      useAppStore.setState({ activeView: 'settings' })
    })
    const settingsViewResult = dispatchChord(view.getByTestId('editor-focus-group-1'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    expect(settingsViewResult.event.defaultPrevented).toBe(false)

    // Hidden pane
    act(() => {
      useAppStore.setState({ activeView: 'terminal' })
    })
    view.rerender(<EditorPaneHarness file={file} groupId="group-1" isVisible={false} />)
    const hiddenResult = dispatchChord(view.getByTestId('editor-focus-group-1'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    expect(hiddenResult.event.defaultPrevented).toBe(false)
    expect(writeClipboardText).not.toHaveBeenCalled()
  })

  it('works inside floating workspace panel even when activeView is not terminal', async () => {
    useAppStore.setState({ activeView: 'settings' })
    const file = makeFile()
    const view = render(<EditorPaneHarness file={file} groupId="float-1" floating />)

    const result = dispatchChord(view.getByTestId('editor-focus-float-1'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(result.event.defaultPrevented).toBe(true)
    expect(writeClipboardText).toHaveBeenCalledWith('/repo/src/index.ts')
  })

  it('consumes repeat keydown events without writing to clipboard again', () => {
    const file = makeFile()
    const view = render(<EditorPaneHarness file={file} />)

    const result = dispatchChord(view.getByTestId('editor-focus-group-1'), {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true,
      repeat: true
    })

    expect(result.event.defaultPrevented).toBe(true)
    expect(result.stopPropagationSpy).toHaveBeenCalled()
    expect(writeClipboardText).not.toHaveBeenCalled()
  })

  it('leaves virtual tabs and combined diffs unconsumed, and handles only copyPath for conflict-review', async () => {
    const virtualModes: readonly OpenFile['mode'][] = ['git-graph', 'check-details', 'pull-request']
    for (const mode of virtualModes) {
      const view = render(<EditorPaneHarness file={makeFile({ id: `virtual-${mode}`, mode })} />)
      const target = view.getByTestId('editor-focus-group-1')
      expect(
        dispatchChord(target, { key: 'p', code: 'KeyP', metaKey: true, altKey: true }).event
          .defaultPrevented
      ).toBe(false)
      expect(
        dispatchChord(target, {
          key: 'c',
          code: 'KeyC',
          metaKey: true,
          altKey: true,
          shiftKey: true
        }).event.defaultPrevented
      ).toBe(false)
      cleanup()
    }

    const combinedSources = [
      'combined-all',
      'combined-uncommitted',
      'combined-branch',
      'combined-commit'
    ] satisfies readonly NonNullable<OpenFile['diffSource']>[]
    for (const diffSource of combinedSources) {
      const view = render(
        <EditorPaneHarness
          file={makeFile({ id: `diff-${diffSource}`, mode: 'diff', diffSource })}
        />
      )
      const target = view.getByTestId('editor-focus-group-1')
      expect(
        dispatchChord(target, { key: 'p', code: 'KeyP', metaKey: true, altKey: true }).event
          .defaultPrevented
      ).toBe(false)
      expect(
        dispatchChord(target, {
          key: 'c',
          code: 'KeyC',
          metaKey: true,
          altKey: true,
          shiftKey: true
        }).event.defaultPrevented
      ).toBe(false)
      cleanup()
    }

    const conflictFile = makeFile({
      id: 'conflict-1',
      mode: 'conflict-review',
      filePath: '/repo/worktree-root',
      relativePath: ''
    })
    const conflictView = render(<EditorPaneHarness file={conflictFile} />)
    const conflictTarget = conflictView.getByTestId('editor-focus-group-1')

    const conflictRel = dispatchChord(conflictTarget, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      altKey: true,
      shiftKey: true
    })
    expect(conflictRel.event.defaultPrevented).toBe(false)
    expect(writeClipboardText).not.toHaveBeenCalled()

    const conflictPath = dispatchChord(conflictTarget, {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(conflictPath.event.defaultPrevented).toBe(true)
    expect(writeClipboardText).toHaveBeenCalledWith('/repo/worktree-root')
  })

  it('ignores auxiliary editable inputs inside the panel while firing on primary editor text surfaces', async () => {
    const file = makeFile()
    const view = render(
      <EditorPaneHarness file={file}>
        <input data-testid="csv-filter-input" />
        <div className="monaco-editor">
          <textarea className="inputarea" data-testid="monaco-inputarea" />
          <div
            className="native-edit-context"
            contentEditable
            suppressContentEditableWarning
            data-testid="monaco-edit-context"
          />
          <div className="find-widget">
            <textarea data-testid="monaco-find-textarea" />
          </div>
          <div className="view-zones">
            <textarea data-testid="diff-note-textarea" />
          </div>
        </div>
        <input data-testid="markdown-search-input" />
        <div
          className="ProseMirror"
          contentEditable
          suppressContentEditableWarning
          data-testid="prosemirror-root"
        >
          <p data-testid="prosemirror-paragraph">hello</p>
          <input data-testid="prosemirror-nested-input" />
        </div>
      </EditorPaneHarness>
    )

    const chords = [
      { key: 'p', code: 'KeyP', metaKey: true, altKey: true, expected: '/repo/src/index.ts' },
      {
        key: 'c',
        code: 'KeyC',
        metaKey: true,
        altKey: true,
        shiftKey: true,
        expected: 'src/index.ts'
      }
    ]

    const auxiliaryTestIds = [
      'csv-filter-input',
      'monaco-find-textarea',
      'diff-note-textarea',
      'markdown-search-input',
      'prosemirror-nested-input'
    ]
    for (const testId of auxiliaryTestIds) {
      const target = view.getByTestId(testId)
      for (const chord of chords) {
        const result = dispatchChord(target, chord)
        expect(result.event.defaultPrevented, `${testId} (${chord.code})`).toBe(false)
      }
    }
    expect(writeClipboardText).not.toHaveBeenCalled()

    const paragraphText = view.getByTestId('prosemirror-paragraph').firstChild
    if (!paragraphText) {
      throw new Error('Expected text node inside ProseMirror paragraph')
    }
    const primaryTargets: [string, EventTarget][] = [
      ['monaco-inputarea', view.getByTestId('monaco-inputarea')],
      ['monaco-edit-context', view.getByTestId('monaco-edit-context')],
      ['prosemirror-root', view.getByTestId('prosemirror-root')],
      ['prosemirror-paragraph', view.getByTestId('prosemirror-paragraph')],
      ['prosemirror-text', paragraphText]
    ]
    for (const [label, target] of primaryTargets) {
      for (const chord of chords) {
        writeClipboardText.mockClear()
        const result = dispatchChord(target, chord)
        await act(async () => {
          await Promise.resolve()
        })
        expect(result.event.defaultPrevented, `${label} (${chord.code})`).toBe(true)
        expect(writeClipboardText).toHaveBeenCalledWith(chord.expected)
      }
    }
  })
})

describe('menu shortcut hints for Copy Path and Copy Relative Path', () => {
  function findMenuItemByText(label: string): Element {
    const items = Array.from(document.body.querySelectorAll('[role="menuitem"]'))
    const match = items.find((item) => item.textContent?.includes(label))
    if (!match) {
      throw new Error(`Expected menuitem containing "${label}"`)
    }
    return match
  }

  function makeTabMenuProps(file: OpenFile): React.ComponentProps<typeof EditorFileTabContextMenu> {
    return {
      file,
      unifiedTabId: 'utab-1',
      groupId: 'group-1',
      isPinned: false,
      isRenaming: false,
      hasTabsToRight: false,
      hasTabsToLeft: false,
      tabCount: 1,
      canRename: true,
      canShowMarkdownPreview: false,
      resolvedLanguage: 'typescript',
      repoConnectionId: null,
      skipMenuFocusRestoreRef: { current: false },
      onActivate: vi.fn(),
      onOpenRenameInput: vi.fn(),
      onTogglePin: vi.fn(),
      onClose: vi.fn(),
      onCloseOthers: vi.fn(),
      onCloseAll: vi.fn(),
      onCloseToRight: vi.fn(),
      onCloseToLeft: vi.fn(),
      onOpenMarkdownPreview: vi.fn()
    }
  }

  function renderLocationMenu(file: OpenFile): void {
    render(
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>trigger</DropdownMenuTrigger>
        <DropdownMenuContent>
          <EditorFileLocationMenuItems file={file} onCopyPath={() => {}} />
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  function renderTabContextMenu(file: OpenFile): void {
    render(
      <ContextMenu open>
        <ContextMenuTrigger>tab</ContextMenuTrigger>
        <EditorFileTabContextMenu {...makeTabMenuProps(file)} />
      </ContextMenu>
    )
  }

  function shortcutText(
    label: string,
    slot: 'dropdown-menu-shortcut' | 'context-menu-shortcut'
  ): string | null {
    return findMenuItemByText(label).querySelector(`[data-slot="${slot}"]`)?.textContent ?? null
  }

  it('omits shortcut badges when unbound and renders formatted hints when overrides exist', () => {
    const file = makeFile()
    useAppStore.setState({ keybindings: {} })
    renderLocationMenu(file)
    expect(shortcutText('Copy Path', 'dropdown-menu-shortcut')).toBeNull()
    expect(shortcutText('Copy Relative Path', 'dropdown-menu-shortcut')).toBeNull()
    cleanup()

    const overrides = {
      'editor.copyPath': ['Mod+Alt+P'],
      'editor.copyRelativePath': ['Mod+Alt+Shift+C']
    }
    useAppStore.setState({ keybindings: overrides })
    const expectedCopyPathLabel = formatOptionalShortcutLabel('editor.copyPath', overrides)
    const expectedCopyRelativeLabel = formatOptionalShortcutLabel(
      'editor.copyRelativePath',
      overrides
    )

    renderLocationMenu(file)
    expect(shortcutText('Copy Path', 'dropdown-menu-shortcut')).toBe(expectedCopyPathLabel)
    expect(shortcutText('Copy Relative Path', 'dropdown-menu-shortcut')).toBe(
      expectedCopyRelativeLabel
    )
    cleanup()

    useAppStore.setState({ keybindings: {} })
    renderTabContextMenu(file)
    expect(shortcutText('Copy Path', 'context-menu-shortcut')).toBeNull()
    expect(shortcutText('Copy Relative Path', 'context-menu-shortcut')).toBeNull()
    cleanup()

    useAppStore.setState({ keybindings: overrides })
    renderTabContextMenu(file)
    expect(shortcutText('Copy Path', 'context-menu-shortcut')).toBe(expectedCopyPathLabel)
    expect(shortcutText('Copy Relative Path', 'context-menu-shortcut')).toBe(
      expectedCopyRelativeLabel
    )
  })

  it('gates shortcut hints on action eligibility while keeping menu items clickable', () => {
    const overrides = {
      'editor.copyPath': ['Mod+Alt+P'],
      'editor.copyRelativePath': ['Mod+Alt+Shift+C']
    }
    useAppStore.setState({ keybindings: overrides })
    const expectedCopyPathLabel = formatOptionalShortcutLabel('editor.copyPath', overrides)

    const conflictFile = makeFile({
      id: 'conflict-1',
      mode: 'conflict-review',
      filePath: '/repo/worktree-root',
      relativePath: 'worktree-root'
    })

    renderLocationMenu(conflictFile)
    expect(shortcutText('Copy Path', 'dropdown-menu-shortcut')).toBe(expectedCopyPathLabel)
    expect(shortcutText('Copy Relative Path', 'dropdown-menu-shortcut')).toBeNull()
    fireEvent.click(findMenuItemByText('Copy Relative Path'))
    expect(writeClipboardText).toHaveBeenCalledWith('worktree-root')
    cleanup()
    writeClipboardText.mockClear()

    renderTabContextMenu(conflictFile)
    expect(shortcutText('Copy Path', 'context-menu-shortcut')).toBe(expectedCopyPathLabel)
    expect(shortcutText('Copy Relative Path', 'context-menu-shortcut')).toBeNull()
    cleanup()

    const combinedDiffFile = makeFile({
      id: 'diff-combined-all',
      mode: 'diff',
      diffSource: 'combined-all',
      filePath: '/repo/all-changes',
      relativePath: 'all-changes'
    })
    renderTabContextMenu(combinedDiffFile)
    expect(shortcutText('Copy Path', 'context-menu-shortcut')).toBeNull()
    expect(shortcutText('Copy Relative Path', 'context-menu-shortcut')).toBeNull()
    fireEvent.click(findMenuItemByText('Copy Path'))
    expect(writeClipboardText).toHaveBeenCalledWith('/repo/all-changes')
    fireEvent.click(findMenuItemByText('Copy Relative Path'))
    expect(writeClipboardText).toHaveBeenLastCalledWith('all-changes')
  })
})
