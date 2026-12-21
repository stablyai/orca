import { describe, expect, it } from 'vitest'
import { CONNECTOR_CLOUD_TURN_ACTIVITY_FEATURE } from '../../shared/connector-cloud-features'
import { toConnectorEvent } from '../connector-cloud/connector-event-wire'
import { ConversationTurnActivity, type ActivityEvent } from './external-conversation-turn-activity'

const CLOUD_FEATURES = new Set([CONNECTOR_CLOUD_TURN_ACTIVITY_FEATURE])

function emitActivityFor(
  source: 'slack' | 'discord' | 'lark' | 'telegram',
  toolName: string,
  toolInput: string,
  steps?: { content: string; status: 'pending' | 'in_progress' | 'completed' }[]
): Promise<ActivityEvent[]> {
  const events: ActivityEvent[] = []
  let now = 10_000
  const watcher = new ConversationTurnActivity({
    emit: (event) => events.push(event),
    readHookRow: () => ({ state: 'working', toolName, toolInput }),
    toldTurn: () => 1_000,
    linkedFor: () => ({
      link: { source, externalId: `${source}:thread-1`, paneKey: 'pane-1', sessionId: 'sess-1' },
      workspace: { worktreeId: 'wt-1' }
    }),
    turnPlan: steps
      ? async () => ({
          tasks: steps.map((step, index) => ({
            id: `t-${index}`,
            content: step.content,
            status: step.status
          }))
        })
      : undefined,
    now: () => now
  })
  watcher.observe('pane-1')
  if (!steps) {
    return Promise.resolve(events)
  }
  now += 5_000
  return new Promise((resolve) => {
    setImmediate(() => {
      watcher.clear()
      resolve(events)
    })
  })
}

describe('ConversationTurnActivity across connectors', () => {
  it('emits identical path-shortened text for Slack, Discord, Lark, and Telegram', async () => {
    const slack = (await emitActivityFor('slack', 'Bash', 'cat /Users/morgan/repo/app.ts'))[0]!
    const discord = (await emitActivityFor('discord', 'Bash', 'cat /Users/morgan/repo/app.ts'))[0]!
    const lark = (await emitActivityFor('lark', 'Bash', 'cat /Users/morgan/repo/app.ts'))[0]!
    const telegram = (
      await emitActivityFor('telegram', 'Bash', 'cat /Users/morgan/repo/app.ts')
    )[0]!

    expect(slack.text).toBe('Running cat app.ts')
    expect(discord.text).toBe('Running cat app.ts')
    expect(lark.text).toBe('Running cat app.ts')
    expect(telegram.text).toBe('Running cat app.ts')

    const slackWire = toConnectorEvent(slack, CLOUD_FEATURES)
    const discordWire = toConnectorEvent(discord, CLOUD_FEATURES)
    expect(slackWire).toMatchObject({ kind: 'activity', text: 'Running cat app.ts' })
    expect(discordWire).toMatchObject({ kind: 'activity', text: 'Running cat app.ts' })
  })

  it('emits path-shortened plan step titles for every connector', async () => {
    const larkEvents = await emitActivityFor('lark', 'TodoWrite', 'plan', [
      { content: 'Update /Users/morgan/repo/src/index.ts', status: 'in_progress' },
      { content: 'Check C:\\Users\\morgan\\repo\\config.json', status: 'pending' }
    ])
    const slackEvents = await emitActivityFor('slack', 'TodoWrite', 'plan', [
      { content: 'Update /Users/morgan/repo/src/index.ts', status: 'in_progress' },
      { content: 'Check C:\\Users\\morgan\\repo\\config.json', status: 'pending' }
    ])

    const expectedSteps = [
      { title: 'Update index.ts', status: 'in_progress' },
      { title: 'Check config.json', status: 'pending' }
    ]
    const larkWithSteps = larkEvents.at(-1)!
    const slackWithSteps = slackEvents.at(-1)!
    expect(larkWithSteps.steps).toEqual(expectedSteps)
    expect(slackWithSteps.steps).toEqual(expectedSteps)
    expect(toConnectorEvent(slackWithSteps, CLOUD_FEATURES)).toMatchObject({
      kind: 'activity',
      text: 'Updating the plan',
      steps: expectedSteps
    })
  })
})
