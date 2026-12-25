import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  botRulesBlock,
  botRulesSections,
  botSessionPreamble,
  buildBotPreamble
} from '../bot-preamble'
import { createBotTurnContext } from '../bot-turn-context'
import { botSessionInstructions } from '../bot-session-instructions'
import { TAKEN } from '../bot-turn-rules.test-fixture'

const SLACK_IDENTITY_LINE =
  "- Slack is always you, the bot: `orca slack` (`find [--search '<words>' --workspace <name>]|read|post|react|edit`; correct a post with `slack edit <ref>`, never a second post; ask your owner if a place or workspace is ambiguous)."
const DISCORD_APP_LINE = '- Discord: `orca discord read` (`orca discord --help`).'
const LARK_APP_LINE =
  '- Feishu / Lark, as yourself: `orca lark find`, `read`, `post`, `react` (`orca lark --help`; never use it in the waking thread — use `orca bot reply`).'
const TELEGRAM_APP_LINE =
  '- Telegram, as yourself: `orca telegram find`, `post` (`orca telegram --help`; never use it in the waking thread — use `orca bot reply`).'
const IMESSAGE_APP_LINE =
  '- iMessage: paired owner only via `orca bot post --to owner` when routed there.'

describe('per-bot chat app rules outside the shared preamble cache', () => {
  it('omits Slack lines for bots without Slack and keeps exact base Slack wording and order when Slack is connected', () => {
    const noApps = buildBotPreamble({
      name: 'Plain',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: []
    })
    expect(noApps).toContain('orca bot connectors')
    expect(noApps).not.toContain('Slack is always you, the bot:')
    expect(noApps).not.toContain('--leave-thread')
    expect(noApps).not.toContain('- `slack` —')

    const withSlack = buildBotPreamble({
      name: 'SlackBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['slack']
    })
    const base = buildBotPreamble({
      name: 'SlackBot',
      agent: 'claude',
      soul: null,
      memory: null
    })
    // Single-app Slack bot stays byte-identical to main's static rules.
    expect(withSlack).toBe(base)
    expect(withSlack).toContain(SLACK_IDENTITY_LINE)
    expect(withSlack).toContain('--leave-thread')
    expect(withSlack).toContain('- `slack` —')

    const withLocalApps = buildBotPreamble({
      name: 'LocalBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['lark', 'telegram', 'discord', 'imessage']
    })
    expect(withLocalApps).toContain(LARK_APP_LINE)
    expect(withLocalApps).toContain(TELEGRAM_APP_LINE)
    expect(withLocalApps).toContain(DISCORD_APP_LINE)
    expect(withLocalApps).toContain(IMESSAGE_APP_LINE)
    expect(withLocalApps).toContain('Multiple chat apps are connected:')
    expect(withLocalApps).toContain(
      'Leave a Lark, Telegram or Discord thread (`orca bot reply --leave-thread`)'
    )
    expect(withLocalApps).not.toContain('Slack is always you, the bot:')
    // Discord exposes read only, never find or waking-thread avoidance.
    expect(withLocalApps).not.toContain('discord find')

    const withDiscordOnly = buildBotPreamble({
      name: 'DiscordBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['discord']
    })
    expect(withDiscordOnly).toContain(DISCORD_APP_LINE)
    expect(withDiscordOnly).not.toContain('never use it in the waking thread')
    expect(withDiscordOnly).not.toContain('Multiple chat apps are connected:')
    expect(withDiscordOnly).not.toContain('Slack is always you, the bot:')

    for (const [source, label] of [
      ['slack', 'Slack'],
      ['lark', 'Lark'],
      ['telegram', 'Telegram'],
      ['discord', 'Discord']
    ] as const) {
      const rendered = buildBotPreamble({
        name: 'ThreadBot',
        agent: 'claude',
        soul: null,
        memory: null,
        chatApps: [source]
      })
      expect(rendered).toContain(`Leave a ${label} thread (\`orca bot reply --leave-thread\`)`)
    }
    const imessageOnly = buildBotPreamble({
      name: 'OwnerOnlyBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['imessage']
    })
    expect(imessageOnly).toContain(IMESSAGE_APP_LINE)
    expect(imessageOnly).not.toContain('--leave-thread')

    // Single-app Slack bot never gets the multi-app line.
    expect(withSlack).not.toContain('Multiple chat apps are connected:')
    expect(withSlack).not.toContain('orca discord')
    const withSlackAndLark = buildBotPreamble({
      name: 'BothBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['slack', 'lark']
    })
    expect(withSlackAndLark).toContain(SLACK_IDENTITY_LINE)
    expect(withSlackAndLark).toContain(
      'Leave a Slack or Lark thread (`orca bot reply --leave-thread`)'
    )
    const withSlackAndDiscord = buildBotPreamble({
      name: 'DiscordSlackBot',
      agent: 'claude',
      soul: null,
      memory: null,
      chatApps: ['slack', 'discord']
    })
    expect(withSlackAndDiscord).toContain(SLACK_IDENTITY_LINE)
    expect(withSlackAndDiscord).toContain(
      'Leave a Slack or Discord thread (`orca bot reply --leave-thread`)'
    )
    expect(withSlackAndDiscord).toContain(DISCORD_APP_LINE)
    expect(withSlackAndDiscord).not.toContain('Multiple chat apps are connected:')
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

    expect(slackPreamble).toContain(SLACK_IDENTITY_LINE)
    expect(plainPreamble).not.toContain('Slack is always you, the bot:')
    expect(plainPreamble).not.toContain('--leave-thread')
    expect(botRulesBlock('claude')).toBe(botRulesSections('claude').block)
    expect(botRulesBlock('claude', null, ['slack'])).toBe(botRulesSections('claude').block)
    expect(botRulesBlock('claude', null, [])).not.toContain('Slack is always you, the bot:')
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
      () => ({ name: 'Scout' }),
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
    expect(updated?.text).toContain(SLACK_IDENTITY_LINE)
    updated?.given(TAKEN)
    expect(await context.plan('s1', msg)).toBeNull()
  })
})
