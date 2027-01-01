import { describe, expect, it } from 'vitest'
import { titleSemanticSignature } from '@/store/terminals/tabs/presentation/terminal-tab-title-classification'
import { resolveTitleDerivedAgentType } from './title-derived-pane-agent-identity'

describe('Gajae Code title callers', () => {
  it('signs a Claude spinner title mentioning gjc as Claude Code, not Gajae Code', () => {
    const title = '◐ fix gjc wrapper'
    expect(titleSemanticSignature(title)).toContain('|Claude Code|')
    expect(titleSemanticSignature(title)).not.toContain('|Gajae Code|')
    expect(resolveTitleDerivedAgentType(title, 'Claude Code')).toBeNull()
  })

  it('resolves and signs a real GJC header as Gajae Code', () => {
    const title = 'GJC: fix auth'
    expect(titleSemanticSignature(title)).toContain('|Gajae Code|')
    expect(resolveTitleDerivedAgentType(title, 'Gajae Code')).toBe('gajae-code')
  })
})
