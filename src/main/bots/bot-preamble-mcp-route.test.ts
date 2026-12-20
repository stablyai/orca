// An MCP server the bot is asked to use isn't blocked by a signed-out native connector (#69097).
import { describe, expect, it } from 'vitest'
import { BOT_AGENTS } from '../../shared/bot-types'
import { botRulesSections } from './bot-preamble'
import { withTeamSharingOn } from './team-share/team-sharing-switch.test-fixture'

const OFFER = 'orca bot connectors --offer <slack|linear|github|google>'

/** The one line of `text` holding `needle`, so a clause is checked in its own bullet. */
function bullet(text: string, needle: string): string {
  const lines = text.split('\n').filter((line) => line.includes(needle))
  expect(lines).toHaveLength(1)
  return lines[0]!
}

function expectMcpRoute(): void {
  for (const agent of BOT_AGENTS) {
    const { identity, block } = botRulesSections(agent)

    const offerLine = bullet(identity, OFFER)
    expect(offerLine).toContain('(unless asked to use an MCP server)')
    expect(offerLine).toContain('never ask for a token or work around it.')
    expect(offerLine).not.toContain('signed out here')
    expect(block).toContain(OFFER)

    const mcpLine = bullet(identity, 'MCP servers')
    expect(mcpLine).toContain('skip native setup and are not working around signed-out connectors')
    expect(mcpLine).toContain('`orca bot tools`')
    expect(mcpLine).toContain('pass on its own sign-in error.')

    const woken = bullet(identity, 'Never comment, review or post there')
    expect(woken).toContain('`orca slack` or an MCP server: that answers twice')

    const work = bullet(identity, 'Everything else is work, done as your owner')
    expect(work).toContain('GitHub with `gh` (`issue|pr view|checks|diff|edit|comment|review`')
    expect(work).toContain('Linear with `orca linear` (`issue|search|list-issues|comment add')

    const slack = bullet(identity, 'Slack is always you, the bot')
    expect(slack).toContain('`orca slack`')
    expect(slack).toContain('slack edit <ref>')

    const attribution = bullet(identity, 'Attribution & reviews:')
    expect(attribution).toContain('on `gh` or MCP writes for non-owners')
    expect(attribution).toContain('`orca linear` adds it')
    expect(attribution).toContain('`orca slack` never does')
  }
}

describe('bot rules for an MCP server while a native connector is signed out', () => {
  it('use it when asked, keep native setup and the waking place, and attribute it', () => {
    expectMcpRoute()
  })

  describe('with team sharing on', () => {
    withTeamSharingOn()

    it('say the same', () => {
      expectMcpRoute()
    })
  })
})
