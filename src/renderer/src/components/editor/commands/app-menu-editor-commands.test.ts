import { describe, expect, it, vi } from 'vitest'
import { routeAppMenuEditAction } from '@/lib/app-commands/app-menu-edit-route'
import { claimRichMarkdownAppMenuHistory } from '@/components/editor/rich-markdown/instance/use-rich-markdown-app-menu-history'
import {
  claimMonacoAppMenuCommand,
  registerAppMenuEditorCommandProvider,
  runFocusedAppMenuEditorCommand
} from './app-menu-editor-commands'

function monaco(focused: boolean) {
  return { hasTextFocus: () => focused, trigger: vi.fn() }
}

describe('app menu commands on the focused editor', () => {
  it('selects and undoes in the focused code editor, not an unfocused one', () => {
    const idle = monaco(false)
    const focused = monaco(true)
    const unregisterIdle = registerAppMenuEditorCommandProvider((command) =>
      claimMonacoAppMenuCommand(idle, command)
    )
    const unregisterFocused = registerAppMenuEditorCommandProvider((command) =>
      claimMonacoAppMenuCommand(focused, command)
    )

    expect(runFocusedAppMenuEditorCommand('select-all')).toBe(true)
    expect(focused.trigger).toHaveBeenCalledExactlyOnceWith(
      'app-menu',
      'editor.action.selectAll',
      null
    )
    expect(idle.trigger).not.toHaveBeenCalled()

    expect(runFocusedAppMenuEditorCommand('undo')).toBe(true)
    expect(focused.trigger).toHaveBeenLastCalledWith('app-menu', 'undo', null)

    unregisterIdle()
    unregisterFocused()
    expect(runFocusedAppMenuEditorCommand('redo')).toBe(false)
  })

  it('undoes focused rich Markdown and leaves an unfocused editor to the native command', () => {
    const run = vi.fn(() => true)
    const undo = vi.fn(() => ({ run }))
    const redo = vi.fn(() => ({ run }))
    const editor = {
      isDestroyed: false,
      view: { hasFocus: () => true },
      chain: () => ({ undo, redo })
    }

    expect(claimRichMarkdownAppMenuHistory(editor, 'undo')).toBe(true)
    expect(undo).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledOnce()

    editor.view.hasFocus = () => false
    expect(claimRichMarkdownAppMenuHistory(editor, 'redo')).toBe(false)
    expect(redo).not.toHaveBeenCalled()

    editor.isDestroyed = true
    editor.view.hasFocus = () => true
    expect(claimRichMarkdownAppMenuHistory(editor, 'undo')).toBe(false)
  })

  it('routes menu undo and select all to the editor before the native editing command', () => {
    const runEditorCommand = vi.fn((command: 'undo' | 'redo' | 'select-all') => command !== 'redo')
    const dispatchSelection = vi.fn(() => false)
    const performNative = vi.fn()
    const handlers = { runEditorCommand, dispatchSelection, performNative }

    routeAppMenuEditAction('undo', handlers)
    expect(runEditorCommand).toHaveBeenCalledWith('undo')
    expect(performNative).not.toHaveBeenCalled()
    expect(dispatchSelection).not.toHaveBeenCalled()

    routeAppMenuEditAction('redo', handlers)
    expect(performNative).toHaveBeenCalledExactlyOnceWith('redo')
    expect(dispatchSelection).not.toHaveBeenCalled()

    routeAppMenuEditAction('select-all', handlers)
    expect(dispatchSelection).not.toHaveBeenCalled()

    runEditorCommand.mockReturnValue(false)
    dispatchSelection.mockReturnValue(true)
    routeAppMenuEditAction('select-all', handlers)
    expect(dispatchSelection).toHaveBeenCalledExactlyOnceWith('select-all')
    expect(performNative).toHaveBeenCalledTimes(1)

    dispatchSelection.mockReturnValue(false)
    routeAppMenuEditAction('copy', handlers)
    expect(runEditorCommand).not.toHaveBeenCalledWith('copy')
    expect(performNative).toHaveBeenLastCalledWith('copy')
  })
})
