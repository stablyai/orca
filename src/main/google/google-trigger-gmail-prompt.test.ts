import { expect, it } from 'vitest'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { automationRunPrompt } from '../automations/automation-event-prompt'
import type { GoogleApi } from './google-api-client'
import { GoogleTriggerChecker } from './google-trigger-checker'
import type { GoogleTriggerState } from './google-trigger-state'

it('puts the verified Gmail reply reference in the trusted prompt', async () => {
  const account = 'owner@example.com'
  const threadId = '18c2f0a1b2c3d4e5'
  const replyId = '18c2f0a1b2c3d4e6'
  const forgedId = '18c2f0a1b2c3d4e7'
  const now = Date.parse('2026-11-22T12:00:00Z')
  const messages = [replyId, forgedId].map((id) => ({
    id,
    threadId,
    labelIds: ['INBOX'],
    internalDate: String(now),
    snippet: 'Here is my reply.',
    payload: {
      headers: [
        { name: 'From', value: 'Sender <sender@example.net>' },
        { name: 'Subject', value: 'Re: Planning' },
        {
          name: 'Authentication-Results',
          value: `mx.google.com; dmarc=${id === replyId ? 'pass' : 'fail'} header.from=example.net`
        }
      ]
    }
  }))
  const get: GoogleApi['get'] = async (_service, url, read) => {
    const endpoint = new URL(url).pathname.split('/').at(-1)
    const body =
      endpoint === 'history'
        ? { historyId: '2', history: [{ messagesAdded: messages.map((message) => ({ message })) }] }
        : messages.find((message) => message.id === endpoint)
    const value = read(body)
    if (value === null) {
      throw new Error(`Unexpected Gmail fixture request: ${url}`)
    }
    return value
  }
  let state: GoogleTriggerState = { accounts: { [account]: { historyId: '1' } }, listeners: {} }
  const events: AutomationRunEvent[] = []
  const checker = new GoogleTriggerChecker({
    automations: () => [
      {
        id: 'auto',
        enabled: true,
        bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
        on: [{ id: 'r1', source: 'gmail', event: 'new_email', from: ['sender@example.net'] }]
      }
    ],
    bots: () => [{ id: 'b1', google: true }],
    accounts: () => [account],
    defaultAccount: async () => ({ email: account }),
    api: () => ({
      email: account,
      get,
      find: get,
      send: async () => {
        throw new Error('No writes')
      },
      bytes: async () => new Uint8Array()
    }),
    runForEvent: async (_automationId, event) => {
      events.push(event)
    },
    readState: () => state,
    writeState: (next) => {
      state = next
    },
    now: () => now,
    tickMs: 60_000
  })
  await checker.tick()
  checker.stop()

  expect(events).toHaveLength(1)
  const [event] = events
  expect(event.subject).toBe('gmail:owner@example.com:thread:18c2f0a1b2c3d4e5')
  const [trusted, quoted] = automationRunPrompt('Review new mail.', event).split('\n<<<\n')
  expect(trusted).toContain(
    'orca gmail read gmail:msg:18c2f0a1b2c3d4e6 --account owner@example.com'
  )
  expect(quoted).toContain(
    'https://mail.google.com/mail/?authuser=owner%40example.com#all/18c2f0a1b2c3d4e5'
  )
  expect(quoted).toContain('Here is my reply.')

  const legacy = automationRunPrompt('Review new mail.', { ...event, key: 'legacy-key' })
  expect(legacy).toContain(
    'orca gmail read gmail:thread:18c2f0a1b2c3d4e5 --account owner@example.com'
  )
  expect(legacy).not.toContain('gmail:msg:')
})
