import { describe, expect, it } from 'vitest'
import { CONNECTOR_CLOUD_TURN_ACTIVITY_FEATURE } from '../../shared/connector-cloud-features'
import { toConnectorEvent } from '../connector-cloud/connector-event-wire'
import type { AgentJournalToolCallItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import {
  CLAUDE_SESSION,
  createFollowupJournalDb,
  localOpenerBody,
  NOW
} from './claude-background-task-followup-journal.test-fixture'
import type { ConversationChat } from './external-conversation-chat'
import { chatPromptFacts } from './external-conversation-chat-prompts'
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
    turnCommand: () =>
      toolName === 'Bash' ? { description: 'Read /Users/morgan/repo/app.ts' } : undefined,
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

    expect(slack.text).toBe('Read app.ts')
    expect(discord.text).toBe('Read app.ts')
    expect(lark.text).toBe('Read app.ts')
    expect(telegram.text).toBe('Read app.ts')

    const slackWire = toConnectorEvent(slack, CLOUD_FEATURES)
    const discordWire = toConnectorEvent(discord, CLOUD_FEATURES)
    expect(slackWire).toMatchObject({ kind: 'activity', text: 'Read app.ts' })
    expect(discordWire).toMatchObject({ kind: 'activity', text: 'Read app.ts' })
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

async function readRunningTool(tool: Pick<AgentJournalToolCallItem, 'name' | 'input'>) {
  const journal = createFollowupJournalDb('example-session')
  try {
    const userItemId = journal.admitUserMessage('msg-1', localOpenerBody('Check reports'), NOW)
    await journal.acceptUserDispatch('msg-1', 'u-1', NOW)
    const turn = claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'u-1')
    journal.writeItem(turn, {
      kind: 'turn',
      turnId: 'u-1',
      state: 'running',
      userItemId,
      startedAt: NOW
    })
    journal.writeItem(
      { provider: 'orca', clientMessageId: 'tool-1' },
      { kind: 'tool-call', callId: 'tool-1', state: 'running', ...tool },
      { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
    )
    await journal.flushWrites()
    const { state, work } = await journal.reads.observer({
      start: 0,
      firstInputSubmissionKey: null,
      authority: {
        handle: 'h',
        record: null,
        handingOver: [],
        continuingUnadmitted: [],
        finalizing: [],
        openedThrough: { epoch: 'e1', sequence: 0 },
        reopenFloor: null,
        operationalRevision: 0,
        stopRevision: 0,
        stop: null
      }
    })
    return { summary: state.summary, toolCommand: work.toolCommand }
  } finally {
    journal.close()
  }
}

describe('a running command read from the chat', () => {
  it('comes from the chat the conversation is linked to', () => {
    const toolCommand = { description: 'Checking the open reports' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: turnCommand reads only publishedWork.
    const chat = {
      publishedWork: (id: string) => (id === 'example-session' ? { toolCommand } : undefined)
    } as unknown as ConversationChat
    const facts = chatPromptFacts({
      current: () => chat,
      ensure: async () => chat,
      onChanged: () => () => {}
    })
    expect(facts.turnCommand('example-session')).toEqual(toolCommand)
    expect(facts.turnCommand('other-session')).toBeUndefined()
  })

  it('reaches the chat app as its description, and leaves the status row as it was', async () => {
    const command = 'example-tool --list reports'
    const described = await readRunningTool({
      name: 'Bash',
      input: { command, description: 'Checking the open reports' }
    })
    const plain = await readRunningTool({ name: 'Bash', input: { command } })
    expect(described.toolCommand).toEqual({ description: 'Checking the open reports' })
    expect(plain.toolCommand).toEqual({})
    expect(described.summary).toMatchObject({ toolName: 'Bash', toolInput: command })
    expect(described.summary).toEqual(plain.summary)
  })
})
