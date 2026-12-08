import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatch as dispatchCliCommand } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'

describe('orchestration send CLI recipientQueue rendering', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('preserves legacy output when recipientQueue is absent', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    vi.spyOn(client, 'call').mockResolvedValue({
      id: 'req_send',
      ok: true,
      result: { message: { id: 'msg_1' } },
      _meta: { runtimeId: 'rt_1' }
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'dispatch:ctx_1'],
        ['subject', 'Ping']
      ]),
      client,
      cwd: '/tmp',
      json: false
    })

    expect(log.mock.calls).toEqual([['messageId=msg_1']])
  })

  it('surfaces recipientQueue and backlog warnings in text, --json, and --full output', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const sendResult = {
      message: { id: 'msg_2' },
      recipientQueue: {
        unreadCount: 6,
        highUnreadCount: 2,
        oldestUnreadAgeSec: 420,
        turnRunning: true
      },
      warnings: [
        {
          code: 'recipient_backlog_stale',
          recipient: 'bot:helper',
          message:
            'Queued behind bot:helper backlog (an active turn is running; 6 unread messages (2 high/urgent); oldest high/urgent unread is 420s old). Consider targeting an idle chat with --chat <id> or starting a new one with --chat new.'
        }
      ]
    }
    vi.spyOn(client, 'call').mockResolvedValue({
      id: 'req_send',
      ok: true,
      result: sendResult,
      _meta: { runtimeId: 'rt_1' }
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'bot:helper'],
        ['subject', 'Urgent review']
      ]),
      client,
      cwd: '/tmp',
      json: false
    })

    const defaultText = String(log.mock.calls[0]?.[0] ?? '')
    expect(defaultText).toContain('messageId=msg_2')
    expect(defaultText).toContain('recipientQueue.unreadCount=6')
    expect(defaultText).toContain('recipientQueue.highUnreadCount=2')
    expect(defaultText).toContain('recipientQueue.oldestUnreadAgeSec=420')
    expect(defaultText).toContain('recipientQueue.turnRunning=true')
    expect(defaultText).toContain('--chat <id>')

    log.mockClear()
    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'bot:helper'],
        ['subject', 'Urgent review']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })

    const parsedJson = JSON.parse(String(log.mock.calls[0]?.[0] ?? '{}'))
    expect(parsedJson).toMatchObject({
      ok: true,
      result: {
        messageId: 'msg_2',
        recipientQueue: {
          unreadCount: 6,
          highUnreadCount: 2,
          oldestUnreadAgeSec: 420,
          turnRunning: true
        },
        warnings: [expect.stringContaining('Queued behind bot:helper backlog')]
      }
    })

    log.mockClear()
    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'bot:helper'],
        ['subject', 'Urgent review'],
        ['full', true]
      ]),
      client,
      cwd: '/tmp',
      json: false
    })

    const fullText = String(log.mock.calls[0]?.[0] ?? '')
    expect(fullText).toContain('Sent msg_2')
    expect(fullText).toContain(
      'Queue: unread=6 highUnread=2 oldestUnreadAgeSec=420 turnRunning=true'
    )
    expect(fullText).toContain('Warning: Queued behind bot:helper backlog')
  })
})
