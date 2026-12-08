import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { GoogleTriggerChecker } from './google-trigger-checker'
import type { GoogleTriggerState } from './google-trigger-state'

it('does not deliver or checkpoint mail returned after the checker stops', async () => {
  const now = Date.parse('2026-12-08T10:00:00Z')
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const delivered: string[] = []
  const checkpoints: GoogleTriggerState[] = []
  const api: GoogleApi = {
    email: 'owner@example.test',
    get: async () => {
      throw new Error('Unexpected collection read')
    },
    find: async (_service, url, read) => {
      if (new URL(url).pathname.endsWith('/history')) {
        return read({
          historyId: '2',
          history: [{ messagesAdded: [{ message: { id: 'mail', threadId: 'thread' } }] }]
        })
      }
      entered.resolve()
      await release.promise
      return read({
        id: 'mail',
        threadId: 'thread',
        internalDate: String(now),
        labelIds: ['INBOX']
      })
    },
    send: async () => {
      throw new Error('Unexpected write')
    },
    bytes: async () => {
      throw new Error('Unexpected download')
    }
  }
  const checker = new GoogleTriggerChecker({
    automations: () => [
      {
        id: 'automation',
        enabled: true,
        bot: { botId: 'bot', runsIn: 'new', resultsTo: 'chat' },
        on: [{ id: 'rule', source: 'gmail', event: 'new_email' }]
      }
    ],
    bots: () => [{ id: 'bot', google: true }],
    accounts: () => [api.email],
    defaultAccount: async () => ({ email: api.email }),
    api: () => api,
    runForEvent: async (_id, event) => {
      delivered.push(event.key)
    },
    readState: () => ({ accounts: { [api.email]: { historyId: '1' } }, listeners: {} }),
    writeState: (state) => checkpoints.push(state),
    now: () => now,
    tickMs: 60_000
  })
  const checking = checker.tick()
  await entered.promise
  checker.stop()
  release.resolve()
  await checking
  expect(delivered).toEqual([])
  expect(checkpoints).toEqual([])
})
