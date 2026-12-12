import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { readTurnEndedItems } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { localBotHomeFilesystem } from './bot-home'
import { createBotTurnContext } from './bot-turn-context'
import { HELD_BOT_RULES } from './bot-turn-rules.test-fixture'

const OLD = '- 2026-11-01 owner fact\n'
const ADDED = '- 2026-11-09 deploys freeze on Fridays'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

it.each([
  { label: 'queued person message', options: undefined },
  { label: 'queued internal mail', options: { internal: true as const } }
])('waits for in-flight turnEnded before a $label reads MEMORY.md', async ({ options }) => {
  const turnContext = createBotTurnContext(localBotHomeFilesystem)
  const secondTurnClaimed = Promise.withResolvers<void>()
  let handovers = 0
  rig = await createQueuedMessageTestRig({
    hostDeps: {
      turnContext: {
        ...turnContext,
        handedOver: (sessionId, message) => {
          turnContext.handedOver?.(sessionId, message)
          handovers += 1
          if (handovers === 2) {
            secondTurnClaimed.resolve()
          }
        }
      }
    }
  })
  const home = join(rig.root, 'bot-home')
  await mkdir(home, { recursive: true })
  await writeFile(join(home, 'SOUL.md'), 'Be brief.\n')
  await writeFile(join(home, 'MEMORY.md'), OLD)
  turnContext.launched(
    SESSION,
    'bot-1',
    home,
    { soul: 'Be brief.\n', memory: OLD },
    true,
    { ...HELD_BOT_RULES, recorded: null },
    false
  )

  const turnEndStarted = Promise.withResolvers<void>()
  const releaseTurnEnd = Promise.withResolvers<void>()
  rig.host.subscribeTurnCompletions({
    id: 'host-turn-context',
    emit: (event) => {
      if (event.type === 'completion') {
        const { sessionId, turnId, outcome } = event.completion
        turnContext.turnEnded?.(
          sessionId,
          turnId,
          async (since) => {
            turnEndStarted.resolve()
            await releaseTurnEnd.promise
            return readTurnEndedItems(await rig!.host.journalReads(sessionId), turnId, since)
          },
          (clientMessageId, body) =>
            writeStructuredAgentSessionOrcaNote(rig!.host, sessionId, clientMessageId, body),
          { outcome }
        )
      }
    }
  })

  const first = await rig.workingSend()
  await rig.settleAccepted(first, 't1')
  rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 't1' },
      { kind: 'turn', turnId: 't1', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  rig.providerEvents().appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 't1-edit' },
    {
      kind: 'tool-call',
      name: 'Edit',
      input: { file_path: join(home, 'MEMORY.md'), new_string: ADDED },
      state: 'completed'
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.host.flushStreamedEvents(SESSION)
  await writeFile(join(home, 'MEMORY.md'), `${OLD}${ADDED}\n`)

  const queued = rig.send('follow up', 'queue-if-active', options)
  await queued.result
  await eventually(async () =>
    expect(await rig!.drafts()).toEqual([{ messageId: queued.id, state: 'waiting' }])
  )

  rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 't1' },
      { kind: 'turn', turnId: 't1', state: 'completed', outcome: 'success', completedAt: NOW },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await rig.host.flushStreamedEvents(SESSION)
  await Promise.all([turnEndStarted.promise, secondTurnClaimed.promise])
  await new Promise((resolve) => setTimeout(resolve, 0))
  releaseTurnEnd.resolve()

  await eventually(() => expect(rig!.dispatch).toHaveBeenCalledTimes(2))
  const secondBody = rig.dispatch.mock.calls[1][0].body
  const sentText = secondBody.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
  expect(sentText).not.toContain('changed outside this chat')
  expect(sentText).not.toContain(ADDED)

  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  expect(page.ok).toBe(true)
  if (page.ok) {
    expect(
      page.page.items.some(
        ({ body }) => body.kind === 'status' && body.presentation === 'bot-context'
      )
    ).toBe(false)
  }
})
