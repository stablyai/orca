// A signed-out native connector must allow chosen MCP servers (#69097) and independently signed-in CLIs (#70473).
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

function expectMcpAndCliRoutes(): void {
  for (const agent of BOT_AGENTS) {
    const { tools, rules, block } = botRulesSections(agent)

    expect(bullet(tools, OFFER)).toContain(
      "isn't connected, unless it asks to use one of your MCP servers or another independently signed-in CLI tool (or your owner set one as their preferred tool):"
    )
    expect(block).toContain(OFFER)

    const signIn = bullet(rules, 'never work around it')
    expect(signIn).toContain('never work around it and never ask for a token.')
    expect(signIn).toContain(
      `Using one of your MCP servers (\`${BOT_ORCA_CLI} bot tools\`) or another independently signed-in CLI tool when asked to (or when your owner set it as their preferred tool) is not working around it: that call skips native setup`
    )
    expect(signIn).toContain(
      'you pass on its own sign-in error without bypassing authentication or asking for a token.'
    )
    expect(signIn).not.toContain('signed out here')

    const woken = bullet(rules, 'Never comment, review or post there')
    expect(woken).toContain(
      `Never comment, review or post there with \`gh\`, \`${BOT_ORCA_CLI} linear\`, \`${BOT_ORCA_CLI} slack\`, an MCP server or another CLI tool: that would answer twice`
    )
    expect(woken).toContain('Labels, assignees, status and other edits there are fine')

    const elsewhere = bullet(rules, 'Anywhere else, do the work')
    expect(elsewhere).toContain(`(\`${BOT_ORCA_CLI} slack\` is always you, the bot)`)
    expect(elsewhere).toContain(
      'Only on a comment or message you write with `gh`, an MCP server or another CLI tool for someone other than your owner, end it with "asked by <name> via <Bot>"'
    )
    expect(elsewhere).toContain(`\`${BOT_ORCA_CLI} linear\` adds it itself`)
    expect(elsewhere).toContain(`\`${BOT_ORCA_CLI} slack\` never gets it`)
    expect(elsewhere).not.toContain('(Slack is always you')
  }
}

describe('MCP servers and independently signed-in CLI tools when a native connector is signed out', () => {
  it('allows requested or preferred tools while preserving sign-in, reply and attribution rules', () => {
    expectMcpAndCliRoutes()
  })

  describe('with team sharing on', () => {
    withTeamSharingOn()

    it('applies the same MCP and CLI rules to shared bots', () => {
      expectMcpAndCliRoutes()
    })
  })
})
