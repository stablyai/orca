// An MCP server the bot is asked to use isn't blocked by a signed-out native connector (#69097).
import { describe, expect, it } from 'vitest'
import { BOT_AGENTS } from '../../shared/bot-types'
import { BOT_ORCA_CLI, botRulesSections } from './bot-preamble'
import { withTeamSharingOn } from './team-share/team-sharing-switch.test-fixture'

const OFFER = `${BOT_ORCA_CLI} bot connectors --offer <slack|linear|github|google>`

/** The one line of `text` holding `needle`, so a clause is checked in its own bullet. */
function bullet(text: string, needle: string): string {
  const lines = text.split('\n').filter((line) => line.includes(needle))
  expect(lines).toHaveLength(1)
  return lines[0]!
}

function expectMcpRoute(): void {
  for (const agent of BOT_AGENTS) {
    const { tools, rules, block } = botRulesSections(agent)

    expect(bullet(tools, OFFER)).toContain(
      "isn't connected, unless it asks to use one of your MCP servers:"
    )
    expect(block).toContain(OFFER)

    const signIn = bullet(rules, 'never work around it')
    expect(signIn).toContain('never work around it and never ask for a token.')
    expect(signIn).toContain(
      `Using one of your MCP servers (\`${BOT_ORCA_CLI} bot tools\`) when asked to is not working around it`
    )
    expect(signIn).toContain('you pass on its own sign-in error.')
    expect(signIn).not.toContain('signed out here')

    const woken = bullet(rules, 'Never comment, review or post there')
    expect(woken).toContain(`\`${BOT_ORCA_CLI} slack\` or an MCP server: that would answer twice`)
    expect(woken).toContain('Labels, assignees, status and other edits there are fine')

    const elsewhere = bullet(rules, 'Anywhere else, do the work')
    expect(elsewhere).toContain(`(\`${BOT_ORCA_CLI} slack\` is always you, the bot)`)
    expect(elsewhere).toContain(
      'comment or message you write with `gh` or an MCP server for someone other than your owner'
    )
    expect(elsewhere).toContain(`\`${BOT_ORCA_CLI} linear\` adds it itself`)
    expect(elsewhere).toContain(`\`${BOT_ORCA_CLI} slack\` never gets it`)
    expect(elsewhere).not.toContain('(Slack is always you')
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
