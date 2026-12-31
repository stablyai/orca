// Costly regressions caught here: a Retry that delivers twice, or that sends a message the chat moved past.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { projectStructuredAgentSessionMessages } from '#shared/agent-session/view/structured-agent-session-message-projection'
import {
  latestRejectedSendRetry,
  unsentCardOf
} from '#shared/native-chat/transcript/continuation/native-chat-rejected-send-retry'
import { readTestJournalSnapshot } from '../../agent-session-journal/chat-reads/journal-observation.test-support'
import { HOST_TEST_SESSION as SESSION } from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import type { RigSendOptions } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentSessionInputNotAdmitted } from '../delivery/structured-agent-session-input-admission'
import { retryRejectedStructuredAgentSessionSend } from './structured-agent-session-rejected-send-retry'

const track = vi.hoisted(() => vi.fn())
vi.mock('../../../telemetry/client', async (original) => ({
  ...(await original<object>()),
  track
}))

let rig: QueuedMessageTestRig
let files: string
let turnedAway: Set<string>
beforeEach(async () => {
  track.mockClear()
  turnedAway = new Set()
  files = await mkdtemp(join(tmpdir(), 'orca-retry-image-'))
  rig = await createQueuedMessageTestRig({ restartable: true })
})
afterEach(async () => {
  await rig.dispose()
  await rm(files, { recursive: true, force: true })
})

const retry = (clientMessageId: string, callerKey = 'desktop', beforeSend?: () => Promise<void>) =>
  retryRejectedStructuredAgentSessionSend(
    rig.host,
    async (params) => {
      await beforeSend?.()
      return rig.host.send({ callerKey }, params)
    },
    { sessionId: SESSION, clientMessageId }
  )

/** Two clients that both saw the message unsent before either one's send was admitted. */
function racingRetries(id: string) {
  const both = Promise.withResolvers<void>()
  let ready = 0
  const together = () => {
    ready += 1
    if (ready === 2) {
      both.resolve()
    }
    return both.promise
  }
  return [retry(id, 'desktop', together), retry(id, 'phone', together)]
}

const outcomes = async (...answers: ReturnType<typeof retry>[]) =>
  (await Promise.all(answers)).map(({ outcome }) => outcome).sort()

async function failedSend(text: string, options?: RigSendOptions): Promise<string> {
  // A failed start leaves the message in the transcript when it replaces an agent mid-handover; any
  // other hands it back to the queue, which keeps its own Send.
  rig.dispatch.mockImplementationOnce(async () => {
    throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
  })
  rig.failNextStart(new Error('the agent could not start'))
  const { id, result } = rig.send(text, undefined, options)
  turnedAway.add(id)
  await result
  await vi.waitFor(async () => {
    expect((await rig.submission(id))?.dispatchState).toBe('rejected')
  }, 3000)
  return id
}

/** The words of every message a provider was handed, and whole bodies where a case compares them. */
const delivered = () =>
  rig.dispatch.mock.calls.flatMap(([{ clientMessageId, body }]) =>
    turnedAway.has(clientMessageId) ? [] : [body]
  )
const words = () =>
  delivered().map((body) => body.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []))[0])

const stopChild = () => {
  const { lifetime } = rig.host.collaboratorsForTests()
  return rig.host.serialize(SESSION, () =>
    lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
}

async function heldSend(text: string): Promise<{ id: string; release: () => void }> {
  await stopChild()
  const starts = rig.starts.mock.calls.length
  const release = rig.holdNextStart()
  const { id, result } = rig.send(text)
  await result
  await vi.waitFor(() => expect(rig.starts.mock.calls.length).toBe(starts + 1), 3000)
  return { id, release }
}

describe('Retry on a message whose agent never started', () => {
  it('delivers the saved message once for racing clients, a lost reply and a reopened host', async () => {
    const image = join(files, 'shot.png')
    await writeFile(image, 'png')
    const id = await failedSend('look at this', {
      imagePath: image,
      carried: { model: 'gpt-5' }
    })
    const { items, submissions } = await readTestJournalSnapshot(rig.journal())
    expect(latestRejectedSendRetry(items, submissions)?.clientMessageId).toBe(id)

    // The window was closed and Orca reopened before anyone pressed Retry.
    await rig.crashRestartHostFromDisk()
    await rig.host.conversation(SESSION)
    expect(delivered()).toEqual([])
    expect(await outcomes(...racingRetries(id))).toEqual(['pending', 'superseded'])
    await vi.waitFor(() => expect(delivered()).toHaveLength(1), 3000)
    // A client that lost the reply presses again, then again after another restart.
    expect(await outcomes(retry(id))).toEqual(['superseded'])
    await rig.crashRestartHostFromDisk()
    await rig.host.conversation(SESSION)
    expect(await outcomes(retry(id), retry(id, 'phone'))).toEqual(['superseded', 'superseded'])

    const original = items.find(({ itemId }) => itemId === agentJournalSubmissionKey(id))!.body
    expect(delivered()).toEqual([original])
    const resent = (await readTestJournalSnapshot(rig.journal())).submissions.at(-1)!
    expect(resent).toMatchObject({ origin: 'client', source: { kind: 'user' } })
    const { options } = (await rig.submission(id))!
    expect(options).toMatchObject({ model: 'gpt-5' })
    expect((await rig.submission(resent.clientMessageId))!.options).toEqual(options)
  })

  it('never holds B and C behind a failed A, which they then supersede', async () => {
    const a = await failedSend('A')
    // B is sent and taken after Retry read A as newest, but before A's own send is admitted.
    const sendB = async () => {
      const b = rig.send('B')
      await b.result
      await vi.waitFor(() => expect(words()).toEqual(['B']), 3000)
      await rig.settleAccepted(b.id, 'b')
    }
    expect(await outcomes(retry(a, 'desktop', sendB))).toEqual(['superseded'])
    await rig.send('C').result
    await vi.waitFor(() => expect(words()).toEqual(['B', 'C']), 3000)
    expect(await outcomes(retry(a))).toEqual(['superseded'])
    expect((await rig.submission(a))?.dispatchState).toBe('rejected')
    expect(words()).toEqual(['B', 'C'])
  })

  it('shows one unsent message with one card, however often its Retry fails', async () => {
    const id = await failedSend('again')
    // The same message sent again, failing the same way under its own id.
    const { items, submissions } = await readTestJournalSnapshot(rig.journal())
    const copy = 'second'
    const again = {
      items: items.map((item) => ({
        ...item,
        itemId: item.itemId.replace(id, copy),
        sequence: item.sequence + 10
      })),
      submissions: submissions.map((send) => ({
        ...send,
        clientMessageId: copy,
        submittedAt: send.resolvedAt! + 1,
        resolvedAt: send.resolvedAt! + 2
      }))
    }
    const both = [
      [...items, ...again.items],
      [...submissions, ...again.submissions]
    ] as const
    const rows = projectStructuredAgentSessionMessages(both[0], [], both[1])
    const offered = latestRejectedSendRetry(...both)
    expect(offered?.clientMessageId).toBe(copy)
    expect(rows.map((row) => row.id)).toEqual(again.items.map(({ itemId }) => itemId))
    expect(rows.every((row) => unsentCardOf(row) !== undefined)).toBe(true)
  })

  it('refuses a message whose image is gone, and sends it once the image is back', async () => {
    const image = join(files, 'gone.png')
    const id = await failedSend('see this', { imagePath: image })
    expect(await retry(id)).toMatchObject({
      outcome: 'refused',
      refusal: { details: { reason: 'attachmentExpired' } }
    })
    expect(delivered()).toEqual([])
    await writeFile(image, 'png')
    expect(await outcomes(retry(id))).toEqual(['pending'])
    await vi.waitFor(() => expect(words()).toEqual(['see this']), 3000)
  })

  it('never sends a message its queued card took back, whatever became of that card, or one that was stopped', async () => {
    // With no agent to replace, the failed start hands the message back to the queue.
    await stopChild()
    rig.failNextStart(new Error('the agent could not start'))
    const { id, result } = rig.send('kept')
    await result
    await vi.waitFor(async () => {
      expect((await rig.submission(id))?.dispatchState).toBe('rejected')
    }, 3000)
    const kept = (await rig.submission(id))?.keptAsQueuedMessageId
    expect(kept).toBeDefined()
    expect(await outcomes(retry(id))).toEqual(['superseded'])
    expect(await rig.deleteQueued(kept!).then(({ ok }) => ok)).toBe(true)
    expect(await outcomes(retry(id))).toEqual(['superseded'])

    const stopped = await heldSend('stopped')
    const stop = rig.stop()
    stopped.release()
    await stop
    await vi.waitFor(async () => {
      expect((await rig.submission(stopped.id))?.dispatchState).toBe('rejected')
    }, 3000)
    expect(await outcomes(retry(stopped.id))).toEqual(['superseded'])
    expect(words()).toEqual([])
  })

  it('reports one outcome per press, by what the provider did with the message', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      const id = await failedSend('count me')
      await retry(id)
      await retry(id)
      const [sent] = (await readTestJournalSnapshot(rig.journal())).submissions.slice(-1)
      await vi.waitFor(() => expect(delivered()).toHaveLength(1), 3000)
      await rig.settleAccepted(sent!.clientMessageId, 'counted')
      const base = { agent_kind: 'codex', sample_rate: 0.01 }
      await vi.waitFor(
        () =>
          expect(
            track.mock.calls.filter(([name]) => name === 'native_chat_start_failure_retry')
          ).toEqual([
            ['native_chat_start_failure_retry', { ...base, outcome: 'superseded' }],
            ['native_chat_start_failure_retry', { ...base, outcome: 'accepted' }]
          ]),
        3000
      )
    } finally {
      random.mockRestore()
    }
  })
})
