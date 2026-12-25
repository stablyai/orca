import { TUI_AGENT_CONFIG } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgentConfig } from '../../../../../../shared/agent-launch/catalog/tui-agent-config-types'
import { resolvePaneTuiAgent, type PaneTuiAgentState } from './terminal-pane-tui-agent'

export type KittyCmdArrowEncoding = NonNullable<TuiAgentConfig['kittyCmdArrowEncoding']>

export function resolveKittyCmdArrowEncodingForPane(
  state: PaneTuiAgentState,
  tabId: string,
  pane: { id: number; leafId: string } | undefined
): KittyCmdArrowEncoding | null {
  const agent = pane ? resolvePaneTuiAgent(state, tabId, pane) : null
  return agent ? (TUI_AGENT_CONFIG[agent].kittyCmdArrowEncoding ?? null) : null
}

/** Translate macOS Cmd+Left/Right to line start/end, which xterm.js does not map. */
export function encodeCommandArrow(
  key: 'ArrowLeft' | 'ArrowRight',
  kittyFlags: number,
  getAgentEncoding?: () => KittyCmdArrowEncoding | null
): string {
  const isLeft = key === 'ArrowLeft'
  // Why: kitty TUIs may bind Ctrl+A/E to app actions (DSH-TUI's dashboard), so they get Home/End
  // unless the agent binds Home/End to app actions instead (OpenCode's first/last message).
  if (kittyFlags > 0 && getAgentEncoding?.() !== 'ctrl-a-e') {
    return isLeft ? '\x1b[H' : '\x1b[F'
  }
  return isLeft ? '\x01' : '\x05'
}
