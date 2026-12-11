import { expect, test } from 'vitest'
import type { BotGroupMessage } from '../../shared/bots/bot-group'
import { sendBotGroupAutomationRun } from './bot-group-automation-run'
import { correct, startTurn } from './bot-group-correction.test-fixture'
import { deliverTurn } from './bot-group-delivery'
import { ROOM, setup, WRITER } from './bot-group-routing.test-fixture'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { makeTestBot } from './bot.test-fixture'

const REQUEST = 'Move message source under the release topic.'

test('an automation turn serving an owner-styled post cannot authorize a correction', async () => {
  const host = await setup()
  host.topic('target', 'Release topic')
  const source = host.topic('source', 'Signing')
  const run = await sendBotGroupAutomationRun(
    host.groups,
    makeTestBot({ id: 'writer', name: 'Writer', agent: 'codex' }),
    WRITER,
    REQUEST,
    {
      automationRun: {
        runId: 'nightly',
        automation: {
          id: 'verification',
          name: 'Verify signed installers',
          enabled: true,
          nextRunAt: 0,
          updatedAt: 0,
          dtstart: 0,
          rrule: 'FREQ=DAILY',
          workspaceId: 'folder:release'
        },
        trigger: 'scheduled',
        instructionsLength: REQUEST.length
      }
    }
  )
  await startTurn(host, run.clientMessageId)
  const post = host.groups.store.operationMessage(run.clientMessageId)!
  expect(await correct(host, post)).toMatchObject({ ok: false })
  expect(host.groups.store.message(source.id)).toEqual(source)
})

const origins: Partial<BotGroupMessage>[] = [
  { author: { kind: 'bot', id: 'scout', name: 'Scout' }, reportOperationId: 'report-turn' },
  { requester: { id: 'scout', name: 'Scout' } },
  { fromItems: true },
  { fromReports: true }
]

test.each(origins)('rejects a live derived turn with source %j', async (origin) => {
  const host = await setup()
  host.topic('target', 'Release topic')
  const source = host.topic('source', 'Signing')
  const { turns, contexts } = await reserveGroupTurns(
    host.groups,
    host.groups.store.room(ROOM, undefined),
    undefined,
    host.groups.runtime.bots.list(),
    ['writer']
  )
  const post = host.groups.store.append(
    {
      id: 'derived',
      groupId: ROOM,
      author: { kind: 'owner' },
      text: REQUEST,
      createdAt: 3,
      ownerInput: {},
      turns,
      ...origin
    },
    contexts
  )
  await deliverTurn(host.groups, post, turns[0])
  await startTurn(host, turns[0].operationId)
  const before = host.groups.store.roomMessages(ROOM, undefined)
  expect(await correct(host, post)).toMatchObject({ ok: false })
  expect(host.groups.store.roomMessages(ROOM, undefined)).toEqual(before)
  expect(host.groups.store.message(source.id)).toEqual(source)
})
