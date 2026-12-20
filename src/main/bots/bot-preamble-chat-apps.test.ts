import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  BOT_ORCA_CLI,
  botRulesBlock,
  botRulesSections,
  botSessionPreamble,
  buildBotPreamble
} from './bot-preamble'
import { createBotTurnContext } from './bot-turn-context'
import { botSessionInstructions } from './bot-session-instructions'
import { TAKEN } from './bot-turn-rules.test-fixture'

const SLACK_DETAIL_LINE = `- Slack, as yourself: \`${BOT_ORCA_CLI} slack find <#channel, link or @person>\`, \`${BOT_ORCA_CLI} slack find --search '<words>' [--workspace <name>]\`, \`${BOT_ORCA_CLI} slack read\`; \`${BOT_ORCA_CLI} slack post\`, \`${BOT_ORCA_CLI} slack react\` (also attach, edit, delete). \`slack post\` prints a ref for this post at once: to correct it, \`slack edit <ref>\` rather than posting again; to follow up in its thread, post to that ref. Both work before Slack has sent it. \`slack post @person\` DMs them. When a place matches more than one, or a source is named without its workspace while you are in more than one, ask your owner which one, naming the choices; never pick one yourself.`
const LARK_APP_LINE = `- Feishu / Lark, as yourself: \`${BOT_ORCA_CLI} lark find\`, \`read\`, \`post\`, \`react\` (\`${BOT_ORCA_CLI} lark --help\`; never use it in the waking thread — use \`${BOT_ORCA_CLI} bot reply\`).`
const IMESSAGE_APP_LINE = `- iMessage: paired owner only via \`${BOT_ORCA_CLI} bot post --to owner\` when routed there.`

describe('per-bot chat app rules outside the shared preamble cache', () => {
  it('omits Slack lines for bots without Slack and keeps exact base Slack wording and order when Slack is connected', () => {
    const noApps = buildBotPreamble({
      name: 'Plain',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: []
    })
    expect(noApps).toContain(`${BOT_ORCA_CLI} bot connectors`)
    expect(noApps).not.toContain('Slack, as yourself:')
    expect(noApps).not.toContain('--card-file')
    expect(noApps).not.toContain('--leave-thread')
    expect(noApps).not.toContain('use the requested app listed below')
    expect(noApps).not.toContain('use the app listed below')

    const withSlack = buildBotPreamble({
      name: 'SlackBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['slack']
    })
    const tools = withSlack.split('## SOUL.md')[0]!
    expect(tools).toContain(SLACK_DETAIL_LINE)
    expect(tools).toContain('--card-file')
    expect(tools).toContain('--leave-thread')
    // Exact base tool order: Linear -> Slack -> Where you were woken -> card -> leave-thread -> multiline -> HTML -> Long text.
    const order = [
      '- Linear, as your owner:',
      '- Slack, as yourself:',
      '- Where you were woken:',
      '- In Slack, use a card',
      '- In a Slack thread, when the person asking you wants you to leave it',
      "- Pass multiline text with the command's file flag",
      '- A whole HTML page (a full document, not a snippet) for a Slack thread',
      '- Long text belongs in your final message'
    ]
    let prev = -1
    for (const marker of order) {
      const idx = tools.indexOf(marker)
      expect(idx).toBeGreaterThan(prev)
      prev = idx
    }
    expect(withSlack).toContain(
      `In a Slack thread, Orca handles the pickup and finished reactions, so never add \`:eyes:\` or \`:white_check_mark:\` yourself.`
    )
    expect(withSlack).toContain(
      `Slack with \`${BOT_ORCA_CLI} slack\` (\`${BOT_ORCA_CLI} slack\` is always you, the bot).`
    )

    const withLocalApps = buildBotPreamble({
      name: 'LocalBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['lark', 'telegram', 'imessage']
    })
    expect(withLocalApps).toContain(LARK_APP_LINE)
    expect(withLocalApps).toContain(IMESSAGE_APP_LINE)
    expect(withLocalApps).toContain('Multiple chat apps are connected:')
    expect(withLocalApps).not.toContain('Slack, as yourself:')
    // Unavailable CLI entry points are omitted until registered.
    expect(withLocalApps).not.toContain('telegram find')

    // Single-app Slack bot never gets the multi-app line.
    expect(withSlack).not.toContain('Multiple chat apps are connected:')
    const withSlackAndLark = buildBotPreamble({
      name: 'BothBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['slack', 'lark']
    })
    expect(withSlackAndLark).toContain(SLACK_DETAIL_LINE)
    expect(withSlackAndLark).toContain(LARK_APP_LINE)
    expect(withSlackAndLark).toContain('Multiple chat apps are connected:')
  })

  it('never leaks one bot’s connected chat apps through the shared rules cache', async () => {
    const slackBot = {
      id: 'b-slack',
      name: 'SlackBot',
      agent: 'claude' as const,
      folderWorkspaceId: 'home-slack',
      slack: { appId: 'A1', teamId: 'T1' },
      slackApps: [{ appId: 'A1', teamId: 'T1' }]
    }
    const plainBot = {
      id: 'b-plain',
      name: 'PlainBot',
      agent: 'claude' as const,
      folderWorkspaceId: 'home-plain',
      slack: null
    }
    const fs = { readText: async () => null }

    const slackPreamble = await botSessionPreamble(
      [slackBot, plainBot],
      { workspaceId: folderWorkspaceKey('home-slack'), launchDirectory: '/tmp/slack' },
      fs
    )
    const plainPreamble = await botSessionPreamble(
      [slackBot, plainBot],
      { workspaceId: folderWorkspaceKey('home-plain'), launchDirectory: '/tmp/plain' },
      fs
    )

    expect(slackPreamble).toContain(SLACK_DETAIL_LINE)
    expect(plainPreamble).not.toContain('Slack, as yourself:')
    expect(plainPreamble).not.toContain('--card-file')
    expect(botRulesSections('claude').block).not.toContain('Slack, as yourself:')
    expect(botRulesBlock('claude')).toBe(botRulesSections('claude').block)
    expect(botRulesBlock('claude', ['slack'])).toContain(SLACK_DETAIL_LINE)
    expect(botRulesBlock('claude', [])).toBe(botRulesSections('claude').block)
  })

  it('refreshes a running chat on the next turn when connected chat apps change', async () => {
    const fs = {
      readText: async () => null,
      listNames: async () => [],
      replaceText: async () => false,
      writeText: async () => false
    }
    let connected: ('slack' | 'imessage')[] = []
    const context = createBotTurnContext(
      fs,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => 'Scout',
      undefined,
      () => connected
    )
    await botSessionInstructions(
      context,
      [{ id: 'b1', name: 'Scout', agent: 'claude', folderWorkspaceId: 'home', slack: null }],
      {
        sessionId: 's1',
        provider: 'claude',
        location: { workspaceId: folderWorkspaceKey('home') },
        providerHandleChain: [],
        instructionsEachStart: false
      },
      '/tmp/scout',
      null,
      fs
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    const msg = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'hi' }]
    }
    const first = await context.plan('s1', msg)
    first?.given(TAKEN)

    // No change -> no rules update.
    expect(await context.plan('s1', msg)).toBeNull()

    // Connect Slack -> next turn receives updated rules containing the Slack line.
    connected = ['slack']
    const updated = await context.plan('s1', msg)
    expect(updated?.text).toContain('[Orca rules update:')
    expect(updated?.text).toContain(SLACK_DETAIL_LINE)
    updated?.given(TAKEN)
    expect(await context.plan('s1', msg)).toBeNull()
  })
})
