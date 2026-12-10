import { describe, expect, it } from 'vitest'
import {
  ALL_TUI_AGENTS,
  EXPLICIT_CONFIG_ONLY_TUI_AGENTS
} from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { buildAgentCatalogEntries } from './agent-catalog-entries'

describe('agent launcher order', () => {
  it('lists every agent once, Antigravity right below Codex, in every launcher', () => {
    expect(TUI_AGENT_AUTO_PICK_ORDER.slice(0, 5)).toEqual([
      'claude',
      'claude-agent-teams',
      'openclaude',
      'codex',
      'antigravity'
    ])
    expect([...TUI_AGENT_AUTO_PICK_ORDER].sort()).toEqual([...ALL_TUI_AGENTS].sort())
    // Explicit-config-only agents (doubao) have a Settings row but no picker presence, so the
    // catalog carries them after every launcher agent.
    expect(buildAgentCatalogEntries().map((entry) => entry.id)).toEqual([
      ...TUI_AGENT_AUTO_PICK_ORDER,
      ...EXPLICIT_CONFIG_ONLY_TUI_AGENTS
    ])
  })
})
