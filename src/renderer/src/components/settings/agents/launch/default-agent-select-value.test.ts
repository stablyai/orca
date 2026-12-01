import { describe, expect, it } from 'vitest'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import {
  DEFAULT_AGENT_AUTO_VALUE,
  DEFAULT_AGENT_BLANK_VALUE,
  defaultTuiAgentToSelectValue,
  resolveDefaultAgentSelectOptions,
  selectValueToDefaultTuiAgent
} from './default-agent-select-value'

const CATALOG: AgentCatalogEntry[] = [
  { id: 'claude', label: 'Claude', cmd: 'claude', homepageUrl: 'https://example.com/claude' },
  { id: 'codex', label: 'Codex', cmd: 'codex', homepageUrl: 'https://example.com/codex' },
  { id: 'grok', label: 'Grok', cmd: 'grok', homepageUrl: 'https://example.com/grok' }
]

describe('default-agent-select-value', () => {
  it('maps persisted defaultTuiAgent values to select values', () => {
    expect(defaultTuiAgentToSelectValue(null)).toBe(DEFAULT_AGENT_AUTO_VALUE)
    expect(defaultTuiAgentToSelectValue(undefined)).toBe(DEFAULT_AGENT_AUTO_VALUE)
    expect(defaultTuiAgentToSelectValue('blank')).toBe(DEFAULT_AGENT_BLANK_VALUE)
    expect(defaultTuiAgentToSelectValue('claude')).toBe('claude')
    expect(defaultTuiAgentToSelectValue('codex')).toBe('codex')
    expect(defaultTuiAgentToSelectValue('removed-agent' as never)).toBe(DEFAULT_AGENT_AUTO_VALUE)
  })

  it('maps select values back to persisted defaultTuiAgent values', () => {
    expect(selectValueToDefaultTuiAgent(DEFAULT_AGENT_AUTO_VALUE)).toBeNull()
    expect(selectValueToDefaultTuiAgent(DEFAULT_AGENT_BLANK_VALUE)).toBe('blank')
    expect(selectValueToDefaultTuiAgent('claude')).toBe('claude')
    expect(selectValueToDefaultTuiAgent('codex')).toBe('codex')
    expect(selectValueToDefaultTuiAgent('not-an-agent')).toBeNull()
  })

  it('round-trips Auto, Blank Terminal, and agent IDs', () => {
    const values = [null, 'blank', 'claude', 'codex', 'grok'] as const
    for (const value of values) {
      expect(selectValueToDefaultTuiAgent(defaultTuiAgentToSelectValue(value))).toBe(value)
    }
  })

  it('filters disabled agents and retains an uninstalled saved default', () => {
    const installed = [CATALOG[0], CATALOG[1]]

    expect(
      resolveDefaultAgentSelectOptions({
        installedAgents: installed,
        disabledTuiAgents: ['codex'],
        savedDefault: null,
        catalog: CATALOG
      }).map((entry) => entry.id)
    ).toEqual(['claude'])

    expect(
      resolveDefaultAgentSelectOptions({
        installedAgents: installed,
        disabledTuiAgents: [],
        savedDefault: 'grok',
        catalog: CATALOG
      }).map((entry) => entry.id)
    ).toEqual(['claude', 'codex', 'grok'])

    expect(
      resolveDefaultAgentSelectOptions({
        installedAgents: installed,
        disabledTuiAgents: [],
        savedDefault: 'blank',
        catalog: CATALOG
      }).map((entry) => entry.id)
    ).toEqual(['claude', 'codex'])
  })
})
