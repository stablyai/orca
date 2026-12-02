import { describe, expect, it } from 'vitest'
import { NeedsYouResponse } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { needsYouItemKey } from './CloudBotNeedsYouList'

const BOT = 'cb_0123456789abcdef01234567'
const item = (slackTeamId: string) => ({
  kind: 'slack_grant_needed',
  botId: BOT,
  slackTeamId,
  title: 'Slack setup needs a new connection from a current member',
  createdAt: 1_800_000_000_000,
  actions: ['open_settings']
})

describe('Needs-you slack_grant_needed', () => {
  it('parses with its workspace, and gives each workspace of a bot its own row', () => {
    const { items } = NeedsYouResponse.parse({ items: [item('T1'), item('T2')] })
    expect(items.map((entry) => [entry.kind, entry.slackTeamId])).toEqual([
      ['slack_grant_needed', 'T1'],
      ['slack_grant_needed', 'T2']
    ])
    expect(new Set(items.map(needsYouItemKey)).size).toBe(2)
  })

  it('reads a kind this build does not know as unknown, keeping the rest of the list', () => {
    const { items } = NeedsYouResponse.parse({
      items: [{ ...item('T1'), kind: 'some_later_kind' }, item('T2')]
    })
    expect(items.map((entry) => entry.kind)).toEqual(['unknown', 'slack_grant_needed'])
  })
})
