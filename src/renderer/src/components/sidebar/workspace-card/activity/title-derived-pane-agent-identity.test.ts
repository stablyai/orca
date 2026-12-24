import { describe, expect, it } from 'vitest'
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

  it.each(['\u2726 Qoder CLI (my-repo)', '\u25C7 Qoder CLI', '\u2726 Fix auth | Working'])(
    'maps Qoder CLI title %s to qoder instead of unknown',
    (title) => {
      expect(TITLE_AGENT_LABEL_TO_TYPE['Qoder CLI']).toBe('qoder')
      expect(resolveTitleDerivedAgentType(title, 'Qoder CLI')).toBe('qoder')
    }
  )

  it.each(['\u2726 Qoder CLI CN (my-repo)', '\u25B2 Qoder CLI CN'])(
    'maps Qoder CLI CN title %s to qoder-cn instead of unknown',
    (title) => {
      expect(TITLE_AGENT_LABEL_TO_TYPE['Qoder CLI CN']).toBe('qoder-cn')
      expect(resolveTitleDerivedAgentType(title, 'Qoder CLI CN')).toBe('qoder-cn')
    }
  )

  it('maps MiMo Code title to mimo-code instead of unknown', () => {
    expect(TITLE_AGENT_LABEL_TO_TYPE['MiMo Code']).toBe('mimo-code')
    expect(resolveTitleDerivedAgentType('MiMo Code', 'MiMo Code')).toBe('mimo-code')
  })
})
