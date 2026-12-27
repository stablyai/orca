// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { ShortcutDispatchInput } from '@/lib/app-commands/app-command-input'
import { sequenceActionTargetYields } from './global-sequence-dispatch'

function makeDispatchInput(
  target: EventTarget | null,
  overrides: Partial<ShortcutDispatchInput> = {}
): ShortcutDispatchInput {
  return {
    key: 'F12',
    code: 'F12',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    target,
    defaultPrevented: false,
    preventDefault: () => {},
    ...overrides
  }
}

describe('sequenceActionTargetYields', () => {
  it('allows editor-owned sequences in Monaco while keeping unrelated global actions protected', () => {
    const monaco = document.createElement('div')
    monaco.className = 'monaco-editor'
    const editorTextarea = document.createElement('textarea')
    monaco.appendChild(editorTextarea)
    document.body.appendChild(monaco)

    const input = makeDispatchInput(editorTextarea)
    expect(
      sequenceActionTargetYields({
        input,
        platform: 'linux',
        overrides: { 'editor.save': ['Ctrl+F12 S'] },
        matchOptions: { context: 'app' },
        actionId: 'editor.save',
        floatingWorkspaceShortcutsActive: true
      })
    ).toBe(false)
    expect(
      sequenceActionTargetYields({
        input,
        platform: 'linux',
        overrides: { 'editor.toggleWordWrap': ['Ctrl+F12 W'] },
        matchOptions: { context: 'app' },
        actionId: 'editor.toggleWordWrap',
        floatingWorkspaceShortcutsActive: true
      })
    ).toBe(false)
    expect(
      sequenceActionTargetYields({
        input,
        platform: 'linux',
        overrides: { 'editor.toggleChangesView': ['Ctrl+F12 C'] },
        matchOptions: { context: 'app' },
        actionId: 'editor.toggleChangesView',
        floatingWorkspaceShortcutsActive: true
      })
    ).toBe(false)
    expect(
      sequenceActionTargetYields({
        input: makeDispatchInput(editorTextarea, { key: 'x', code: 'KeyX' }),
        platform: 'linux',
        overrides: { 'sidebar.sleepingWorkspaces.toggle': ['Ctrl+X H'] },
        matchOptions: { context: 'app' },
        actionId: 'sidebar.sleepingWorkspaces.toggle',
        floatingWorkspaceShortcutsActive: true
      })
    ).toBe(true)

    monaco.remove()
  })

  it('yields editor-owned sequences inside unrelated text inputs', () => {
    const plainInput = document.createElement('input')
    document.body.appendChild(plainInput)

    expect(
      sequenceActionTargetYields({
        input: makeDispatchInput(plainInput, { key: 'x', code: 'KeyX' }),
        platform: 'linux',
        overrides: { 'editor.save': ['Ctrl+X S'] },
        matchOptions: { context: 'app' },
        actionId: 'editor.save',
        floatingWorkspaceShortcutsActive: true
      })
    ).toBe(true)

    plainInput.remove()
  })

  it('allows floating-workspace tab sequences in floating xterm targets while yielding unrelated global actions', () => {
    const floatingPanel = document.createElement('div')
    floatingPanel.setAttribute('data-floating-terminal-panel', '')
    const xterm = document.createElement('div')
    xterm.className = 'xterm'
    const xtermTextarea = document.createElement('textarea')
    xtermTextarea.className = 'xterm-helper-textarea'
    xterm.appendChild(xtermTextarea)
    floatingPanel.appendChild(xterm)
    document.body.appendChild(floatingPanel)

    const input = makeDispatchInput(xtermTextarea, { key: 'x', code: 'KeyX' })
    expect(
      sequenceActionTargetYields({
        input,
        platform: 'linux',
        overrides: { 'tab.newTerminal': ['Ctrl+X T'] },
        matchOptions: { context: 'terminal', terminalShortcutPolicy: 'orca-first' },
        actionId: 'tab.newTerminal',
        floatingWorkspaceShortcutsActive: true
      })
    ).toBe(false)
    expect(
      sequenceActionTargetYields({
        input,
        platform: 'linux',
        overrides: { 'tab.close': ['Ctrl+X W'] },
        matchOptions: { context: 'terminal', terminalShortcutPolicy: 'orca-first' },
        actionId: 'tab.close',
        floatingWorkspaceShortcutsActive: true
      })
    ).toBe(false)
    expect(
      sequenceActionTargetYields({
        input,
        platform: 'linux',
        overrides: { 'sidebar.left.toggle': ['Ctrl+X B'] },
        matchOptions: { context: 'terminal', terminalShortcutPolicy: 'orca-first' },
        actionId: 'sidebar.left.toggle',
        floatingWorkspaceShortcutsActive: true
      })
    ).toBe(true)

    floatingPanel.remove()
  })
})
