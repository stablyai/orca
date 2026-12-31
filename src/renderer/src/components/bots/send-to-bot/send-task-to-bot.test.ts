import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { botTaskAttachment, type BotTask } from '#shared/bots/bot-task-handoff'
import { publishBots } from '@/lib/bot-catalog-snapshot'

const host = vi.hoisted(() => ({
  start: vi.fn(),
  send: vi.fn(),
  open: vi.fn(),
  track: vi.fn()
}))
vi.mock('@/lib/bot-catalog', async () => ({
  readHostBots: (await import('@/lib/bot-catalog-snapshot')).readHostBots,
  startBotSession: host.start
}))
vi.mock(
  '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender',
  () => ({ sendStructuredAgentSessionMessage: host.send })
)
vi.mock('../chats/bot-session-open', () => ({ openReviewedBotChat: host.open }))
vi.mock('@/diagnostics/telemetry/telemetry', () => ({ track: host.track }))
import { workspaceAttachmentLabel } from '@/lib/workspace/references/worktree-attachment-editing'
import { sendTaskToBot } from './send-task-to-bot'
import {
  githubSendTarget,
  gitlabSendTarget,
  jiraSendTarget,
  linearSendTarget
} from './send-task-to-bot-open'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send reads only these fields of a bot.
const bot = { id: 'b1', name: 'Triage', paused: false, hostId: 'local' } as unknown as Bot
const target = {
  key: 'picker-1',
  task: { provider: 'github', url: 'https://github.example.com/acme/web/issues/4', number: 4 },
  title: 'Spinner never stops',
  surface: 'list'
} as const
const results = (): unknown[] => host.track.mock.calls.map(([, props]) => props.result)

describe('sendTaskToBot', () => {
  beforeEach(() => {
    publishBots([bot])
    host.start.mockResolvedValue('chat-1')
    host.send.mockReturnValue({ outcome: Promise.resolve('recorded') })
    host.open.mockResolvedValue(true)
  })
  afterEach(() => {
    publishBots([])
    vi.resetAllMocks()
  })

  it('sends the task to the new chat, then opens it', async () => {
    expect(await sendTaskToBot(target, bot, 'Find it')).toBeNull()
    expect(host.send).toHaveBeenCalledWith({
      sessionId: 'chat-1',
      target: { kind: 'local' },
      text: 'https://github.example.com/acme/web/issues/4\n\nFind it',
      callerKeepsText: true
    })
    expect(host.open).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1' }), 'chat-1')
    expect(host.track.mock.calls).toEqual([
      ['bot_task_sent', { provider: 'github', surface: 'list', result: 'sent', has_note: true }]
    ])
  })

  it('starts nothing for a bot deleted or paused since it was picked', async () => {
    publishBots([])
    expect(await sendTaskToBot(target, bot, '')).toContain('Triage')
    publishBots([{ ...bot, paused: true }])
    expect(await sendTaskToBot(target, bot, '')).toContain('Triage')
    expect(host.start).not.toHaveBeenCalled()
    expect(results()).toEqual(['bot_unavailable', 'bot_unavailable'])
  })

  it('keeps the picker open when the chat does not start or the host refuses the message', async () => {
    host.start.mockRejectedValueOnce(new Error('No room'))
    expect(await sendTaskToBot(target, bot, '')).toBe('Something went wrong. Try again.')
    host.send.mockReturnValueOnce({ outcome: Promise.resolve('returned') })
    expect(await sendTaskToBot(target, bot, '')).toContain('Triage')
    expect(host.open).not.toHaveBeenCalled()
    expect(results()).toEqual(['start_failed', 'send_failed'])
  })

  it('opens the chat for an unconfirmed message, so a retry never sends the task twice', async () => {
    host.send.mockReturnValueOnce({ outcome: Promise.resolve('unconfirmed') })
    expect(await sendTaskToBot(target, bot, '')).toBeNull()
    expect(host.open).toHaveBeenCalledTimes(1)
    expect(results()).toEqual(['unconfirmed'])
  })

  it('starts nothing for a link that carries credentials', async () => {
    const task = { ...target.task, url: 'https://user:token@github.example.com/acme/web/issues/4' }
    expect(await sendTaskToBot({ ...target, task }, bot, '')).toContain('Triage')
    expect(host.start).not.toHaveBeenCalled()
    expect(results()).toEqual(['invalid_task'])
  })
})

describe('the picked task in the picker', () => {
  const github = (url: string): BotTask =>
    githubSendTarget({ url, number: 412, title: 'Spinner never stops' }, 'list').task
  const gitlab = (type: 'issue' | 'mr', path: string, number: number): BotTask =>
    gitlabSendTarget(
      { type, url: `https://gitlab.example.com/acme/web/-/${path}/${number}`, number, title: 'T' },
      'list'
    ).task

  it.each<[string, BotTask]>([
    ['Issue #412', github('https://github.com/acme/web/issues/412')],
    ['PR #412', github('https://github.example.com/acme/web/pull/412')],
    ['Issue #412', gitlab('issue', 'issues', 412)],
    ['MR !45', gitlab('mr', 'merge_requests', 45)],
    [
      'ENG-412',
      linearSendTarget(
        { url: 'https://linear.example.com/a/issue/ENG-412', identifier: 'ENG-412', title: 'T' },
        'list'
      ).task
    ],
    [
      'PROJ-412',
      jiraSendTarget(
        { url: 'https://jira.example.com/browse/PROJ-412', key: 'PROJ-412', title: 'T' },
        'board'
      ).task
    ]
  ])('names it %s', (label, task) => {
    expect(workspaceAttachmentLabel(botTaskAttachment(task))).toBe(label)
  })
})
