import { describe, expect, it } from 'vitest'
import { getAgentLabel } from '../../../../../../shared/agent-status/title/agent-title-identity'
import {
  TITLE_AGENT_LABEL_TO_TYPE,
  resolveTitleDerivedAgentType
} from './title-derived-pane-agent-identity'

describe('resolveTitleDerivedAgentType', () => {
  it.each(['⠋ ZCode', 'ZCode ready', 'ZCode - action required'])(
    'maps synthesized ZCode title %s to zcode instead of unknown',
    (title) => {
      expect(TITLE_AGENT_LABEL_TO_TYPE.ZCode).toBe('zcode')
      expect(resolveTitleDerivedAgentType(title, 'ZCode')).toBe('zcode')
    }
  )

  it.each([
    ['\u2726 Qoder CLI (my-repo)', 'Qoder CLI', 'qoder'],
    ['\u2726 Fix auth | Working', 'Qoder CLI', 'qoder'],
    ['\u25B2 Qoder CLI CN', 'Qoder CLI CN', 'qoder-cn'],
    ['MiMo Code', 'MiMo Code', 'mimo-code'],
    ['opencode2', 'OpenCode 2', 'opencode2']
  ])('resolves title %s (%s) to %s', (title, label, agentType) => {
    expect(resolveTitleDerivedAgentType(title, label)).toBe(agentType)
  })

  it.each([
    'opencode2',
    'opencode2.exe',
    'opencode2 working',
    'opencode2: fix auth',
    '\u280b opencode2'
  ])('labels OpenCode 2 title %s in agent-title-identity and resolves it to opencode2', (title) => {
    const label = getAgentLabel(title)
    expect(label).toBe('OpenCode 2')
    expect(resolveTitleDerivedAgentType(title, label!)).toBe('opencode2')
  })

  it('keeps opencode titles labeled as OpenCode', () => {
    expect(getAgentLabel('opencode')).toBe('OpenCode')
  })
})
