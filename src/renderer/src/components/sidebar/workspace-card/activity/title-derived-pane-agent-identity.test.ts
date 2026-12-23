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
})
