// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { resolveTerminalAgentTabShortcut } from './terminal-agent-tab-shortcut'

const WORKTREE_ID = 'repo1::/path/main'

function resolveBoundAgentTab(respectTextFocus = true): string | null {
  return resolveTerminalAgentTabShortcut({
    activeWorktreeId: WORKTREE_ID,
    keybindings: { 'tab.newAgent.claude': ['Mod+Shift+K'] },
    matchShortcut: (actionId) => actionId === 'tab.newAgent.claude',
    includeTerminal: false,
    respectTextFocus
  }).actionId
}

describe('agent tab shortcut with text focus', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  it('yields while a Monaco editor textarea owns focus', () => {
    const editor = document.createElement('div')
    editor.className = 'monaco-editor'
    const textarea = document.createElement('textarea')
    editor.append(textarea)
    document.body.append(editor)
    textarea.focus()

    expect(resolveBoundAgentTab()).toBeNull()
  })

  it("yields while Monaco's native EditContext div owns focus", () => {
    const editor = document.createElement('div')
    editor.className = 'monaco-editor'
    const editContext = document.createElement('div')
    editContext.className = 'native-edit-context'
    editContext.tabIndex = -1
    editor.append(editContext)
    document.body.append(editor)
    editContext.focus()

    expect(resolveBoundAgentTab()).toBeNull()
  })

  it('still fires when the terminal helper textarea owns focus', () => {
    const textarea = document.createElement('textarea')
    textarea.className = 'xterm-helper-textarea'
    document.body.append(textarea)
    textarea.focus()

    expect(resolveBoundAgentTab()).toBe('tab.newAgent.claude')
  })

  it('still fires when focus is outside a text field', () => {
    expect(resolveBoundAgentTab()).toBe('tab.newAgent.claude')
  })

  it('lets explicit command selections run while a search input has focus', () => {
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()

    expect(resolveBoundAgentTab()).toBeNull()
    expect(resolveBoundAgentTab(false)).toBe('tab.newAgent.claude')
  })
})
