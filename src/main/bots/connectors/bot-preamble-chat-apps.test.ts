import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botRulesBlock, botRulesSections, botSessionPreamble } from '../turns/bot-preamble'

const SLACK_IDENTITY_LINE =
  "- Slack: `orca slack`, as yourself; a request for your owner's own tool covers that request only (`find [--search '<words>' --workspace <name>]|read|post|react|edit`; correct a post with `slack edit <ref>`, never a second post; ask your owner if a place or workspace is ambiguous)."

describe('per-bot chat app rules outside the shared preamble cache', () => {
  it('never leaks one bot’s connected chat apps through the shared rules cache', async () => {
    const slackBot = {
      id: 'b-slack',
      choices: BOT_WORK_CHOICE_DEFAULTS,
      name: 'SlackBot',
      agent: 'claude' as const,
      folderWorkspaceId: 'home-slack',
      slack: { appId: 'A1', teamId: 'T1' },
      slackApps: [{ appId: 'A1', teamId: 'T1' }]
    }
    const plainBot = {
      id: 'b-plain',
      choices: BOT_WORK_CHOICE_DEFAULTS,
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
    expect(plainPreamble).not.toContain('- Slack: `orca slack`')
    expect(plainPreamble).not.toContain('--leave-thread')
    expect(botRulesBlock('claude')).toBe(botRulesSections('claude').block)
    expect(botRulesBlock('claude', null, ['slack'])).toBe(botRulesSections('claude').block)
    expect(botRulesBlock('claude', null, [])).not.toContain('- Slack: `orca slack`')
  })

  it('tells an assistant how questions reach Slack and its other chats, when it has both', () => {
    const slack = { slack: { appId: 'A1', teamId: 'T1' } }
    const telegramBots = [{ telegramBotId: '900', botUsername: 'scout_bot' }]
    const [inSlack, inChat] = [
      'your own Slack thread/DM, `item set` says',
      "Ask an item's decision with"
    ]
    const both = botRulesBlock('claude', {
      name: 'Both',
      choices: BOT_WORK_CHOICE_DEFAULTS,
      ...slack,
      telegramBots
    })
    expect([both.includes(inSlack), both.includes(inChat)]).toEqual([true, true])
    const only = botRulesBlock('claude', {
      name: 'Slack',
      choices: BOT_WORK_CHOICE_DEFAULTS,
      ...slack
    })
    expect([only.includes(inSlack), only.includes(inChat)]).toEqual([true, false])
  })
})
