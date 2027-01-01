import { describe, expect, it } from 'vitest'
import {
  TITLE_AGENT_LABEL_TO_TYPE,
  resolveTitleDerivedAgentType
} from './title-derived-pane-agent-identity'

describe('resolveTitleDerivedAgentType', () => {
  it('preserves explicit-title agents instead of demoting them to unknown', () => {
    expect(resolveTitleDerivedAgentType('\u280b Claude Agent Teams', 'Claude Code')).toBe(
      'claude-agent-teams'
    )
    expect(resolveTitleDerivedAgentType('\u280b Prime Agent', 'Claude Code')).toBe('prime-agent')
    expect(resolveTitleDerivedAgentType('\u280b Command Code', 'Claude Code')).toBe('command-code')
    expect(resolveTitleDerivedAgentType('\u280b task - qwen-code', 'Claude Code')).toBe('qwen-code')
    expect(resolveTitleDerivedAgentType('\u280b OpenClaw', 'Claude Code')).toBe('openclaw')

    expect(TITLE_AGENT_LABEL_TO_TYPE['Claude Agent Teams']).toBe('claude-agent-teams')
    expect(TITLE_AGENT_LABEL_TO_TYPE['Prime Agent']).toBe('prime-agent')
    expect(TITLE_AGENT_LABEL_TO_TYPE['Command Code']).toBe('command-code')
    expect(TITLE_AGENT_LABEL_TO_TYPE['Qwen Code']).toBe('qwen-code')
    expect(TITLE_AGENT_LABEL_TO_TYPE.OpenClaw).toBe('openclaw')
  })

  it('keeps existing mapped agents and returns null for unanchored titles', () => {
    expect(resolveTitleDerivedAgentType('\u280b Codex', 'Codex')).toBe('codex')
    expect(resolveTitleDerivedAgentType('\u280b Working on tests', 'Claude Code')).toBeNull()
  })
})
