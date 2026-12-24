import {
  followRestartSelection,
  settleRestartSelection
} from './structured-agent-session-input-readiness'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { attachStartupAttemptFields } from '../acquisition/structured-agent-session-attach-context'
// A send whose caller withdrew it while the journal was busy must not be admitted, and the caller's
// own error must come back, not a journal write failure.
import { describe, expect, it } from 'vitest'
import { admitStructuredAgentSessionSend } from './structured-agent-session-send-admission'

type Context = Parameters<typeof admitStructuredAgentSessionSend>[0]
type SendContext = Parameters<typeof admitStructuredAgentSessionSend>[1]

describe('send admission', () => {
  it('refuses inside the admission write when the caller withdrew the send', async () => {
    const committed: unknown[] = []
    const withdrawn = new Error('withdrawn')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only these; the write runs its preparation before committing, as the SQL journal does
    const ctx = {
      sessionId: 's1',
      logger: { warn: () => {} },
      fence: 1,
      agent: 'claude',
      agents: { definition: () => undefined },
      journal: {
        write: async (operation: unknown, prepare: () => unknown) => {
          await prepare()
          committed.push(operation)
          return { value: { kind: 'admitted', value: { clientMessageId: 'm1' } } }
        }
      }
    } as unknown as SendContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preparation past the caller's check reads the live session, which this chat no longer has
    const context = { deps: { store: {} }, sessions: new Map() } as unknown as Context

    await expect(
      admitStructuredAgentSessionSend(context, ctx, {
        envelope: { clientOperationId: 'm1' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check' }] },
        admitting: () => {
          throw withdrawn
        }
      })
    ).rejects.toBe(withdrawn)
    expect(committed).toEqual([])
  })
})

it('keeps one acquisition authority through a queued handoff and settles only its submission', () => {
  const targetAccount = { accountId: null, current: () => true }
  const session: Pick<StructuredAgentSessionHostSession, 'restartSelection'> = {
    restartSelection: { messageId: 'card', targetAccount, verifiedSuccessor: () => true }
  }
  followRestartSelection(session, {
    origin: 'host',
    clientMessageId: 'submitted',
    queuedMessageId: 'card'
  })
  settleRestartSelection(session, 'card')
  const fields = (
    startedFor: string,
    account?: Parameters<typeof attachStartupAttemptFields>[0]['targetAccount']
  ) => attachStartupAttemptFields({ startedFor, targetAccount: account }, session.restartSelection)
  expect(fields('card')).toEqual({})
  expect(fields('submitted')).toEqual({ targetAccount })
  const explicit = { accountId: 'other', current: () => true }
  expect(fields('other', explicit)).toEqual({ targetAccount: explicit })
  expect(() => fields('submitted', explicit)).toThrow()
  settleRestartSelection(session, 'submitted')
  expect(fields('submitted')).toEqual({})
  const current = () => true
  session.restartSelection = { messageId: 'legacy', current }
  expect(fields('legacy')).toEqual({ restartAccountCurrent: current })
  expect(() => fields('legacy', targetAccount)).toThrow()
})
