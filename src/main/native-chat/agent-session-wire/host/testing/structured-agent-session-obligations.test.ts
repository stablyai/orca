import { afterEach, expect, it } from 'vitest'
import type { JournalWriterEffect } from '../../../agent-session-journal/journal-writer-effects'
import { usageLimitContinueMutation } from '../../recovery/structured-agent-session-usage-limit-continue-message'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

it('checks continuation membership at COMMIT while the old host still sees the tab open', async () => {
  rig = await createQueuedMessageTestRig()
  const { host, store } = rig
  const database = host.deps.journalDatabase
  await store.setSessionTabVisibility(SESSION, true)
  const member = store.openMember(SESSION)!
  const journal = (await host.conversation(SESSION)).journal
  const record = store.getRecord(SESSION)!
  const fence = record.lease.runtimeFence
  const resetsAt = NOW + 60_000
  await appendUsageLimitedTurn(journal, { fence, resetsAt })
  const cut = (await journal.reads.usageLimitCut())!
  const tab = (visible: boolean, background?: true): JournalWriterEffect => ({
    kind: 'store',
    mutation: {
      input: { kind: 'command', command: { kind: 'tab-visibility', sessionId: SESSION, visible, background, legacyTabIds: [] } }
    }
  })

  // The grouped visibility transitions retain the original open identity.
  await database.effects([tab(false), tab(true)])
  await database.effects([tab(false, true)])
  await expect(database.assertOpenMember(SESSION, member)).resolves.toBeUndefined()

  const send = async () => {
    const params = await usageLimitContinueMutation({
      sessionId: SESSION, cut, at: NOW + 60_000, expectedRuntimeFence: fence
    })
    const result = await host.send({ callerKey: 'trusted-local:usage-limit-continue' }, {
      ...params,
      expectedContinuationLaunch: {
        member, runtimeFence: fence, launchFence: record.launchedAccount?.fence,
        executionHostId: store.hostId, cutResetAt: resetsAt
      }
    })
    expect(result).toMatchObject({ ok: false, refusal: { details: { reason: 'continuationSuperseded' } } })
    expect(await journal.reads.submission(params.envelope.clientOperationId)).toBeUndefined()
  }

  // The writer has committed the close. Hold its result outside the main store's adoption path.
  await database.effects([tab(false)])
  expect(store.openMember(SESSION)).toBe(member)
  await send()
  await database.effects([tab(true)])
  expect(store.openMember(SESSION)).toBe(member)
  await send()
})
