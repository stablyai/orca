import { afterEach, describe, expect, it } from 'vitest'
import { orcaStopRowBody } from '../../termination/structured-agent-session-orca-stop-row'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** A turn its opener started, cut by a usage limit or by a crash; `providerKey` names the opener as
 *  Codex does after a restore, with an id the journal holds no row for. */
async function cutTurn(memorySave: boolean, cut: 'usage-limit' | 'crash', providerKey = false) {
  rig = await createQueuedMessageTestRig()
  const journal = (await rig.host.conversation(HOST_TEST_SESSION)).journal
  const fence = rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
  const opener = { provider: 'orca' as const, clientMessageId: 'opener' }
  await journal.appendItem(
    opener,
    {
      ...hostTestMessage('opener'),
      ...(memorySave ? { origin: 'memory-save' as const } : {})
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const turn = { provider: 'orca' as const, clientMessageId: 'cut-turn' }
  await journal.appendItem(
    turn,
    {
      kind: 'turn',
      turnId: 'cut-turn',
      providerTurnId: 'cut-turn',
      ...(cut === 'crash'
        ? { state: 'interrupted' as const }
        : { state: 'completed' as const, outcome: 'failure' as const, completedAt: 2 }),
      userItemId: providerKey ? 'codex:thread:turn:0' : agentJournalItemKey(opener),
      startedAt: 1
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'limit' },
    cut === 'crash'
      ? orcaStopRowBody(undefined, 'crash')
      : {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: 10 } }),
            { surface: 'row' }
          )
        },
    { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
  return journal
}

describe.each([
  ['its own key', false],
  ['a provider key', true]
])('a cut turn whose opener is named by %s', (_, providerKey) => {
  it('a usage-limited ordinary turn is a cut Orca may continue (control)', async () => {
    const journal = await cutTurn(false, 'usage-limit', providerKey)
    expect(await journal.reads.usageLimitCut()).toMatchObject({ resetsAt: 10 })
  })

  it('a usage-limited memory save is never continued', async () => {
    const journal = await cutTurn(true, 'usage-limit', providerKey)
    expect(await journal.reads.usageLimitCut()).toBeNull()
  })

  it('a crash-cut ordinary turn is offered after the restart (control)', async () => {
    const journal = await cutTurn(false, 'crash', providerKey)
    expect((await journal.reads.restartCut()).turn).not.toBeNull()
    expect(await journal.reads.orcaStopCut()).toMatchObject({ cause: 'crash' })
  })

  it('a crash-cut memory save is never offered or continued', async () => {
    const journal = await cutTurn(true, 'crash', providerKey)
    expect((await journal.reads.restartCut()).turn).toBeNull()
    expect(await journal.reads.orcaStopCut()).toBeNull()
  })
})
