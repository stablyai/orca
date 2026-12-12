import { describe, expect, it } from 'vitest'
import { ConversationTurnActivity, type ActivityEvent } from './external-conversation-turn-activity'

const link = {
  source: 'slack',
  externalId: 'T0TEAM:D0DM:D0DM:U0BOT',
  paneKey: 'pane-1',
  sessionId: 'chat-1',
  bot: { kind: 'bot', botId: 'bot-1' }
} as const

function activityTold(activityShown?: () => boolean): ActivityEvent[] {
  const events: ActivityEvent[] = []
  new ConversationTurnActivity({
    emit: (event) => events.push(event),
    readHookRow: () => ({ state: 'working', toolName: 'Bash', toolInput: 'pnpm test' }),
    toldTurn: () => 1,
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt' } }),
    ...(activityShown ? { activityShown } : {}),
    now: () => 1_000
  }).observe(link.paneKey)
  return events
}

describe('turn activity and the Slack progress message', () => {
  it('tells what the turn runs by default', () => {
    expect(activityTold().map((event) => event.kind)).toEqual(['activity'])
  })

  it("tells nothing where the bot's owner turned the progress message off", () => {
    expect(activityTold(() => false)).toEqual([])
  })
})
