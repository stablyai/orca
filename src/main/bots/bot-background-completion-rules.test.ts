// Bot rules promise a later turn after background work only to agents checked to start one.
import { describe, expect, it } from 'vitest'
import { botRulesSections } from './bot-preamble'
import { withTeamSharingOn } from './team-share/team-sharing-switch.test-fixture'

const LATER_TURN =
  'If background work you started finishes after this turn, Quibo starts a later turn to report it.'

describe('bot rules on a later turn after background work', () => {
  it('state it for a known agent and say nothing about it for Codex or an unproven agent', () => {
    expect(botRulesSections('claude').rules).toContain(LATER_TURN)
    for (const agent of ['codex', 'cursor'] as const) {
      const { rules } = botRulesSections(agent)
      expect(rules).not.toContain('background work you started')
      expect(rules).not.toContain('started on its own')
    }
  })

  it('keeps teammate wording out of bot rules when team sharing is off', () => {
    const off = botRulesSections('claude').rules
    expect(off).not.toContain("requester's Home Chat if elsewhere")
    expect(off).toContain('your Chat if elsewhere')
  })

  describe('with team sharing on', () => {
    withTeamSharingOn()

    it('includes teammate wording in bot rules', () => {
      const on = botRulesSections('claude').rules
      expect(on).toContain("requester's Home Chat if elsewhere")
    })
  })
})
