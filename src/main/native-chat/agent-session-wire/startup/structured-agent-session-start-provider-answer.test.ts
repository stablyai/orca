import { expect, it, vi } from 'vitest'
import { JournalIndeterminateWriteError } from '../../agent-session-journal/sql-writer/journal-sql-owner-worker'
import { recordStartedHandle } from './structured-agent-session-start-provider-answer'

type Args = Parameters<typeof recordStartedHandle>

const link = { linkId: 'new', origin: 'forked', handle: { nativeId: 'copy' } }

// Deleting a copy the chat already points at would lose the conversation.
it.each([
  ['saved', undefined, 'new', true, []],
  ['surely not saved', new Error('disk full'), 'old', false, ['discard']],
  ['maybe saved', new JournalIndeterminateWriteError('no answer'), 'old', false, []],
  [
    'maybe saved, wrapped',
    new Error('append failed', { cause: new JournalIndeterminateWriteError('no answer') }),
    'old',
    false,
    []
  ],
  ['saved before a later failure', new Error('late'), 'new', false, []],
  ['already being deleted by a close', undefined, 'old', false, [], false]
])('deletes a copy only when its link was surely not saved: %s', async (...row) => {
  const [, failure, head, recorded, deletions, claimed = true] = row
  const order: string[] = []
  const context = {
    deps: {
      store: {
        getRecord: () => ({ providerHandleChain: [{ linkId: head }] }),
        conversationReceipts: { providerHandle: () => ({}) }
      },
      logger: { warn: vi.fn() }
    },
    now: () => 1,
    sessions: new Map([
      [
        's',
        {
          journal: {
            appendItem: async () => {
              order.push('save')
              if (failure) {
                throw failure
              }
            }
          }
        }
      ]
    ])
  }
  const event = {
    sessionId: 's',
    fence: 1,
    link,
    linkNotice: 'continued-in-copy',
    unsavedCopy: {
      claim: () => {
        order.push('claim')
        return claimed
      },
      discard: async () => void order.push('discard')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields saving a handle reads
  const args = [context, event] as unknown as Args
  expect(await recordStartedHandle(...args)).toBe(recorded)
  expect(order).toEqual(claimed ? ['claim', 'save', ...deletions] : ['claim'])
})
