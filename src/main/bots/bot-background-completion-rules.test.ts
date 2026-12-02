// Bot rules promise a later turn after background work only to agents checked to start one.
import { describe, expect, it } from 'vitest'
import { botRulesSections } from './bot-preamble'

const LATER_TURN =
  'If background work you started finishes after this turn, Orca starts a later turn to report it.'
const QUIET_EXCEPTION = 'a later turn started by finished background work, a look-around run'

describe('bot rules on a later turn after background work', () => {
  it('state it for a known agent and say nothing about it for Codex or an unproven agent', () => {
    expect(botRulesSections('claude').rules).toContain(LATER_TURN)
    expect(botRulesSections('claude').rules).toContain(QUIET_EXCEPTION)
    for (const agent of ['codex', 'cursor'] as const) {
      const { rules } = botRulesSections(agent)
      expect(rules).not.toContain('background work you started')
      expect(rules).not.toContain('started on its own')
      expect(rules).not.toContain('finished background work')
      expect(rules).toContain('Discord message, a look-around run')
    }
  })
})
