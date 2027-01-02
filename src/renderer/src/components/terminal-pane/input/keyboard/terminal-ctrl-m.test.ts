import { describe, expect, it } from 'vitest'
import { admitDashboardSnapshot } from '../../../../../../main/ipc/dashboard/dashboard-payload-validation'
import { resolveDashboardCardTerminalInput } from '../../../dashboard/snapshot/dashboard-card-terminal-input'
import { resolvePreviewShortcutAction } from '../../../standalone-terminal/input/preview-terminal-shortcuts'
import { hasCtrlMCsiUAuthorityForPane, hasCtrlMCsiUAuthorityForPaneKey } from './terminal-ctrl-m'
import type { PaneTuiAgentState } from './terminal-pane-tui-agent'
import {
  resolveTerminalShortcutAction,
  type TerminalShortcutEvent
} from './terminal-shortcut-policy'

function makeState(overrides: Partial<PaneTuiAgentState> = {}): PaneTuiAgentState {
  return {
    paneForegroundAgentByPaneKey: {},
    agentLaunchConfigByPaneKey: {},
    runtimePaneTitlesByTabId: {},
    ...overrides
  }
}

function ctrlMEvent(overrides: Partial<TerminalShortcutEvent> = {}): TerminalShortcutEvent {
  return {
    key: 'm',
    code: 'KeyM',
    ctrlKey: true,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    ...overrides
  }
}

const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const SIBLING_LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PANE_KEY = `tab-1:${LEAF_ID}`
const GROK_PANE = {
  id: 1,
  leafId: LEAF_ID,
  terminal: { buffer: { active: { type: 'alternate' } } }
}

describe('Grok Ctrl+M CSI-u shortcut policy (#9736)', () => {
  it('sends CSI-u Ctrl+M for Grok at kittyFlags=0 on macOS, Linux, and Windows (including alt screen and Caps Lock)', () => {
    const state = makeState({
      paneForegroundAgentByPaneKey: {
        [PANE_KEY]: { agent: 'grok', agentEvidence: 'process-read', shellForeground: false }
      }
    })
    const hasAuthority = () => hasCtrlMCsiUAuthorityForPane(state, 'tab-1', GROK_PANE)

    expect(
      resolveTerminalShortcutAction(ctrlMEvent(), {
        isMac: true,
        getKittyKeyboardFlagsActivePane: () => 0,
        hasCtrlMCsiUAuthority: hasAuthority
      })
    ).toEqual({ type: 'sendInput', data: '\x1b[109;5u' })

    expect(
      resolveTerminalShortcutAction(ctrlMEvent(), {
        isMac: false,
        isWindows: false,
        getKittyKeyboardFlagsActivePane: () => 0,
        hasCtrlMCsiUAuthority: hasAuthority
      })
    ).toEqual({ type: 'sendInput', data: '\x1b[109;5u' })

    expect(
      resolveTerminalShortcutAction(ctrlMEvent({ key: 'M' }), {
        isMac: false,
        isWindows: true,
        getKittyKeyboardFlagsActivePane: () => 0,
        hasCtrlMCsiUAuthority: hasAuthority
      })
    ).toEqual({ type: 'sendInput', data: '\x1b[109;5u' })
  })

  it('defers Ctrl+M to xterm.js when kitty keyboard flags are active', () => {
    expect(
      resolveTerminalShortcutAction(ctrlMEvent(), {
        isMac: true,
        getKittyKeyboardFlagsActivePane: () => 1,
        hasCtrlMCsiUAuthority: () => true
      })
    ).toBeNull()
  })

  it('keeps legacy CR for non-Grok, shell, sibling, and revoked panes', () => {
    const grokLaunchState = makeState({
      agentLaunchConfigByPaneKey: { [PANE_KEY]: { identity: { agentType: 'grok' } } }
    })
    expect(hasCtrlMCsiUAuthorityForPane(grokLaunchState, 'tab-1', GROK_PANE)).toBe(true)
    expect(
      hasCtrlMCsiUAuthorityForPane(grokLaunchState, 'tab-1', { id: 2, leafId: SIBLING_LEAF_ID })
    ).toBe(false)

    const grokTitleState = makeState({
      runtimePaneTitlesByTabId: { 'tab-1': { 1: 'grok' } }
    })
    expect(hasCtrlMCsiUAuthorityForPane(grokTitleState, 'tab-1', GROK_PANE)).toBe(true)

    const claudeState = makeState({
      paneForegroundAgentByPaneKey: {
        [PANE_KEY]: { agent: 'claude', agentEvidence: 'process-read', shellForeground: false }
      }
    })
    expect(hasCtrlMCsiUAuthorityForPane(claudeState, 'tab-1', GROK_PANE)).toBe(false)

    const shellVetoState = makeState({
      paneForegroundAgentByPaneKey: {
        [PANE_KEY]: { agent: null, shellForeground: true }
      },
      agentLaunchConfigByPaneKey: { [PANE_KEY]: { identity: { agentType: 'grok' } } },
      runtimePaneTitlesByTabId: { 'tab-1': { 1: 'grok' } }
    })
    expect(hasCtrlMCsiUAuthorityForPane(shellVetoState, 'tab-1', GROK_PANE)).toBe(false)

    const revokedVetoState = makeState({
      paneForegroundAgentByPaneKey: {
        [PANE_KEY]: { agent: 'grok', routingRevoked: true, shellForeground: false }
      },
      agentLaunchConfigByPaneKey: { [PANE_KEY]: { identity: { agentType: 'grok' } } },
      runtimePaneTitlesByTabId: { 'tab-1': { 1: 'grok' } }
    })
    expect(hasCtrlMCsiUAuthorityForPane(revokedVetoState, 'tab-1', GROK_PANE)).toBe(false)

    expect(
      resolveTerminalShortcutAction(ctrlMEvent(), {
        isMac: true,
        getKittyKeyboardFlagsActivePane: () => 0,
        hasCtrlMCsiUAuthority: () =>
          hasCtrlMCsiUAuthorityForPane(shellVetoState, 'tab-1', GROK_PANE)
      })
    ).toBeNull()
  })

  it('matches logical key M rather than physical KeyM (AZERTY) and ignores extra modifiers', () => {
    const context = {
      isMac: true,
      getKittyKeyboardFlagsActivePane: () => 0,
      hasCtrlMCsiUAuthority: () => true
    }

    // AZERTY physical KeyM produces ','; physical Semicolon produces logical 'm'.
    expect(
      resolveTerminalShortcutAction(ctrlMEvent({ key: ',', code: 'KeyM' }), context)
    ).toBeNull()
    expect(
      resolveTerminalShortcutAction(ctrlMEvent({ key: 'm', code: 'Semicolon' }), context)
    ).toEqual({ type: 'sendInput', data: '\x1b[109;5u' })

    expect(
      resolveTerminalShortcutAction(ctrlMEvent({ key: 'M', shiftKey: true }), context)
    ).toBeNull()
    expect(resolveTerminalShortcutAction(ctrlMEvent({ altKey: true }), context)).toBeNull()
    expect(
      resolveTerminalShortcutAction(ctrlMEvent({ ctrlKey: false, metaKey: true }), context)
    ).toBeNull()
  })

  it('preserves Grok Ctrl+M authority through dashboard preview snapshots and validation', () => {
    const grokState = {
      paneForegroundAgentByPaneKey: {
        [PANE_KEY]: {
          agent: 'grok' as const,
          agentEvidence: 'process-read' as const,
          shellForeground: false
        }
      },
      agentLaunchConfigByPaneKey: {}
    }
    const terminalInput = resolveDashboardCardTerminalInput(grokState, {
      ptyId: 'pty-1',
      worktreeId: 'wt-1',
      paneKey: PANE_KEY,
      cwd: '/repo',
      shellOverride: null,
      launchAgent: 'grok',
      clientPlatform: 'darwin',
      userAgent: 'Macintosh',
      osRelease: undefined
    })

    expect(terminalInput.ctrlMCsiU).toBe(true)
    expect(
      hasCtrlMCsiUAuthorityForPaneKey(
        {
          paneForegroundAgentByPaneKey: {
            [PANE_KEY]: { agent: null, shellForeground: true }
          },
          agentLaunchConfigByPaneKey: { [PANE_KEY]: { identity: { agentType: 'grok' } } }
        },
        PANE_KEY
      )
    ).toBe(false)

    const previewAction = resolvePreviewShortcutAction(ctrlMEvent(), {
      clientPlatform: 'darwin',
      macOptionAsAlt: 'false',
      optionKeyLocations: 0,
      keybindings: undefined,
      terminalInput,
      getKittyKeyboardFlags: () => 0,
      terminalShortcutPolicy: 'orca-first'
    })
    expect(previewAction).toEqual({ type: 'sendInput', data: '\x1b[109;5u' })

    const baseCard = {
      paneKey: PANE_KEY,
      ptyId: 'pty-1',
      agentType: 'grok',
      bucket: 'idle',
      dotState: 'idle',
      task: '',
      repoId: 'repo-1',
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: LEAF_ID,
      repoName: 'repo',
      worktreeName: 'main',
      startedAt: 1,
      finishedAt: null,
      stateChangedAt: 1,
      unseen: false
    }

    const admitted = admitDashboardSnapshot({
      generatedAt: 1,
      cards: [{ ...baseCard, terminalInput }]
    })
    expect(admitted?.droppedCardCount).toBe(0)
    expect(admitted?.snapshot.cards[0]?.terminalInput?.ctrlMCsiU).toBe(true)

    const rejected = admitDashboardSnapshot({
      generatedAt: 1,
      cards: [{ ...baseCard, terminalInput: { ...terminalInput, ctrlMCsiU: 'yes' } }]
    })
    expect(rejected?.droppedCardCount).toBe(1)
  })
})
