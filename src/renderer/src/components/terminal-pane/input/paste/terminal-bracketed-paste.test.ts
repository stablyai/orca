import { describe, expect, it, vi } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { resolveProtectedMultilinePasteOptionsForPane } from './terminal-agent-paste-bracketing'
import { pasteTextIntoTerminalPane } from './terminal-pane-paste-dispatch'
import {
  markTerminalBracketedPasteInterrupted,
  observeTerminalBracketedPasteModeOutput,
  pasteTerminalText
} from './terminal-bracketed-paste'

function createTerminal(bracketedPasteMode = true) {
  const terminal = {
    modes: {
      bracketedPasteMode
    },
    options: {
      ignoreBracketedPasteMode: false as boolean | undefined
    },
    input: vi.fn(),
    paste: vi.fn()
  }
  return terminal
}

describe('terminal bracketed paste policy', () => {
  it('encodes Windows input-record newlines atomically and sanitizes escape bytes', () => {
    const terminal = createTerminal(false)

    pasteTerminalText(terminal, '\none\r\ntwo\x1b[201~', {
      windowsInputRecordNewline: 'alt-enter'
    })

    expect(terminal.input).toHaveBeenCalledWith('\x1b\rone\x1b\rtwo␛[201~')
    expect(terminal.paste).not.toHaveBeenCalled()
  })

  it('ignores partial mode output seen before an interrupt', () => {
    const terminal = createTerminal(true)
    const observedIgnoreValues: (boolean | undefined)[] = []
    terminal.paste.mockImplementation(() => {
      observedIgnoreValues.push(terminal.options.ignoreBracketedPasteMode)
    })

    observeTerminalBracketedPasteModeOutput(terminal, '\x1b[?20')
    markTerminalBracketedPasteInterrupted(terminal)
    observeTerminalBracketedPasteModeOutput(terminal, '04h')
    pasteTerminalText(terminal, 'commit')

    expect(observedIgnoreValues).toEqual([true])
  })

  it('detects split compound bracketed paste mode output', () => {
    const terminal = createTerminal(true)
    const observedIgnoreValues: (boolean | undefined)[] = []
    terminal.paste.mockImplementation(() => {
      observedIgnoreValues.push(terminal.options.ignoreBracketedPasteMode)
    })

    markTerminalBracketedPasteInterrupted(terminal)
    observeTerminalBracketedPasteModeOutput(terminal, '\x1b[?25;1000;1002;1003;1004;1006;20')
    observeTerminalBracketedPasteModeOutput(terminal, '04h')
    pasteTerminalText(terminal, 'commit')

    expect(observedIgnoreValues).toEqual([false])
  })

  const leafId = '11111111-1111-4111-8111-111111111111'
  const paneKey = `tab-1:${leafId}`
  const claudeRow: AgentStatusEntry = {
    paneKey,
    state: 'done',
    prompt: '',
    updatedAt: 1,
    stateStartedAt: 1,
    stateHistory: [],
    agentType: 'claude'
  }
  const claudeForeground: PaneForegroundAgentEntry = { agent: 'claude', shellForeground: false }
  const shellForeground: PaneForegroundAgentEntry = { agent: null, shellForeground: true }
  const otherProgramForeground: PaneForegroundAgentEntry = {
    agent: null,
    routingRevoked: true,
    shellForeground: false
  }

  it.each([
    { pane: 'live agent', foreground: claudeForeground, row: undefined, stripped: false },
    { pane: 'agent known only by its row', foreground: undefined, row: claudeRow, stripped: false },
    { pane: 'plain shell', foreground: undefined, row: undefined, stripped: true },
    {
      pane: 'shell with a dead agent row',
      foreground: shellForeground,
      row: claudeRow,
      stripped: true
    },
    {
      pane: 'editor with a dead agent row',
      foreground: otherProgramForeground,
      row: claudeRow,
      stripped: true
    }
  ])('after Ctrl+C, single-line paste in $pane: stripped=$stripped', async (scenario) => {
    const terminal = createTerminal(true)
    const observedIgnoreValues: (boolean | undefined)[] = []
    terminal.paste.mockImplementation(() => {
      observedIgnoreValues.push(terminal.options.ignoreBracketedPasteMode)
    })
    markTerminalBracketedPasteInterrupted(terminal)

    await pasteTextIntoTerminalPane({
      pane: { id: 1, leafId, terminal },
      text: 'x'.repeat(2048),
      source: 'keyboard',
      ptyId: 'pty-1',
      runtime: { kind: 'local', platform: 'win32', runtimeKey: 'local:win32' },
      transport: undefined,
      inputKind: 'driving',
      isTargetCurrent: () => true,
      canContinue: () => true,
      planOptions: resolveProtectedMultilinePasteOptionsForPane({
        isWindowsClient: true,
        hostPlatform: 'win32',
        agentStatusByPaneKey: acceptedAgentStatuses(scenario.row ? [[paneKey, scenario.row]] : []),
        paneForegroundAgentByPaneKey: scenario.foreground ? { [paneKey]: scenario.foreground } : {},
        tabId: 'tab-1',
        leafId
      })
    })

    expect(observedIgnoreValues).toEqual([scenario.stripped])
  })
})
