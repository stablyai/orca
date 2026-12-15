import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { resolveKittyCmdArrowEncodingForPane } from './terminal-command-arrow'
import { resolveTerminalShortcutAction } from './terminal-shortcut-policy'

const tabId = 'tab-1'
const pane = { id: 1, leafId: '11111111-1111-4111-8111-111111111111' }
const paneKey = makePaneKey(tabId, pane.leafId)

function cmdArrow(key: 'ArrowLeft' | 'ArrowRight', kittyFlags: number, agent: TuiAgent | null) {
  const state = {
    runtimePaneTitlesByTabId: {},
    paneForegroundAgentByPaneKey: { [paneKey]: { agent, shellForeground: false } },
    agentLaunchConfigByPaneKey: {}
  }
  const event = { key, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }
  return resolveTerminalShortcutAction(
    event,
    true,
    'false',
    0,
    false,
    undefined,
    undefined,
    () => kittyFlags,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => resolveKittyCmdArrowEncodingForPane(state, tabId, pane)
  )
}

describe('macOS Cmd+Left/Right', () => {
  it('sends Ctrl+A/E to OpenCode under kitty flags because Home/End jump to its first/last message', () => {
    for (const agent of ['opencode', 'opencode2'] as const) {
      expect(cmdArrow('ArrowLeft', 1, agent)).toEqual({ type: 'sendInput', data: '\x01' })
      expect(cmdArrow('ArrowRight', 1, agent)).toEqual({ type: 'sendInput', data: '\x05' })
    }
  })

  it('sends Home/End to DSH-TUI and generic kitty clients so Ctrl+A/E app bindings stay free', () => {
    for (const agent of ['dsh', null] as const) {
      expect(cmdArrow('ArrowLeft', 1, agent)).toEqual({ type: 'sendInput', data: '\x1b[H' })
      expect(cmdArrow('ArrowRight', 1, agent)).toEqual({ type: 'sendInput', data: '\x1b[F' })
    }
  })

  it('sends readline Ctrl+A/E without kitty flags', () => {
    for (const agent of ['opencode', 'dsh', null] as const) {
      expect(cmdArrow('ArrowLeft', 0, agent)).toEqual({ type: 'sendInput', data: '\x01' })
      expect(cmdArrow('ArrowRight', 0, agent)).toEqual({ type: 'sendInput', data: '\x05' })
    }
  })
})
