import { expect, it, onTestFinished, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { runJournalTransaction } from '../native-chat/agent-session-journal/database/journal-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-migrations'
import {
  fillJournalConnectorReplies,
  recordJournalConnectorReplies,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { prepareSlackAnswerPresentation } from '../native-chat/agent-session-journal/connector-replies/journal-slack-answer-presentation'
import {
  SlackAnswerPresentationSchema,
  SLACK_PRESENTATION_UNCONFIRMED,
  slackAnswerText
} from '../../shared/connectors/slack-answer-presentation'
import { ConnectorReplyOutbox, drainReplyId } from './connector-reply-outbox'
import type { ConnectorReplyBody } from './connector-replies'

const presentation = SlackAnswerPresentationSchema.parse({
  v: 1,
  text: 'East led.',
  visual: {
    kind: 'table',
    title: 'Sales',
    source: 'sales.csv',
    columns: [{ label: 'Region' }, { label: 'Sales', unit: 'count' }],
    rows: [['East', 32]]
  }
})

it.each([100, 1000])(
  'does not read prepared bodies for an ordinary reply behind %i unsupported answers',
  async (count) => {
    const db = new Database(':memory:')
    onTestFinished(() => db.close())
    migrateJournalDomainSchema(db)
    const account = 'account'
    const conversation = { source: 'slack', externalId: 'slack:T1:C1:1.2' }
    const addReply = (deliveryId: string, turnItemId: string, prepared = false) => {
      const turn = { sessionId: 'session', epoch: 'epoch', turnItemId }
      if (prepared) {
        db.prepare(`INSERT INTO journal_items
          (session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,kind,lifecycle_state,payload_json)
          VALUES(?,?,?,?,1,1,0,0,'turn','running','{}')`).run(
          turn.sessionId,
          turn.epoch,
          turnItemId,
          Number(turnItemId)
        )
        if (!prepareSlackAnswerPresentation(db, turn, presentation)) {
          throw new Error('expected a prepared answer')
        }
      }
      recordJournalConnectorReplies(db, turn, deliveryId, false, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'What happened?' }],
        connectorDelivery: { account, deliveryId, conversation }
      })
      return fillJournalConnectorReplies(
        db,
        [
          {
            account,
            deliveryId,
            answerDeliveryId: deliveryId,
            turnItemId,
            outcome: 'answered',
            prose: prepared ? slackAnswerText(presentation) : 'An ordinary answer.',
            ...(prepared ? { presentationTurn: turn } : {})
          }
        ],
        10
      )
    }
    const ids = Array.from(
      { length: count },
      (_, index) => `prepared-${index.toString().padStart(4, '0')}`
    )
    runJournalTransaction(db, () => {
      ids.forEach((id, index) => addReply(id, String(index + 1), true))
    })
    const posted: ConnectorReplyBody[] = []
    let presentations = false
    let generation = 0
    let returnedBodies = 0
    let largestPage = 0
    let wakes = 0
    const prepare = vi.spyOn(db, 'prepare')
    const jsonParse = vi.spyOn(JSON, 'parse')
    onTestFinished(() => {
      prepare.mockRestore()
      jsonParse.mockRestore()
    })
    const outbox = new ConnectorReplyOutbox(
      account,
      () => ({
        read: async (sessionId) => readJournalConnectorReplies(db, sessionId),
        readOwed: async (owner, after, limit, selection) => {
          const page = readOwedJournalConnectorReplies(db, owner, after, limit, selection)
          returnedBodies += page.filter((row) => row.fill?.presentation).length
          largestPage = Math.max(largestPage, page.length)
          return page
        },
        fillOutcomes: async () => false,
        sent: async (keys) => sentJournalConnectorReplies(db, keys, 11)
      }),
      {
        owed: () => {},
        wake: () => {
          wakes++
        },
        route: () => ({
          outbox: false,
          presentations,
          presentationGeneration: generation,
          client: {
            push: () => {},
            hostName: () => 'qa',
            post: async (body) => {
              posted.push(body)
              return { ok: true, value: null }
            }
          }
        })
      }
    )
    onTestFinished(() => outbox.retire())

    await outbox.drain()
    expect(outbox.owed).toBe(count)
    expect(posted).toEqual([])
    expect(addReply('z-ordinary', 'ordinary')).toBe(1)
    prepare.mockClear()
    jsonParse.mockClear()
    returnedBodies = 0
    await outbox.drain()
    const bodyReads = prepare.mock.calls.filter(([sql]) =>
      /\bpresentation_json\b/i.test(sql)
    ).length
    const presenceSqls = prepare.mock.calls
      .map(([sql]) => sql)
      .filter((sql) =>
        /EXISTS\s*\(\s*SELECT 1 FROM journal_slack_answer_presentations\b/i.test(sql)
      )
    const bodyParses = jsonParse.mock.calls.length
    expect(posted.map((body) => body.answerDeliveryId)).toEqual(['z-ordinary'])
    expect(outbox.owed).toBe(count)
    expect({ bodyReads, bodyParses, returnedBodies }).toEqual({
      bodyReads: 0,
      bodyParses: 0,
      returnedBodies: 0
    })
    expect(presenceSqls).toHaveLength(Math.ceil((count + 1) / 200))
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${presenceSqls[0]}`)
      .all(32 * 1024, 32 * 1024 + 1, account, 200)
      .map((row) => String(row.detail))
      .join('\n')
    expect(plan).toMatch(
      /SEARCH p USING PRIMARY KEY \(session_id=\? AND epoch=\? AND turn_item_id=\?\)/i
    )
    expect(plan).not.toMatch(/\bSCAN (?:p|journal_slack_answer_presentations)\b/i)

    const missingTurn = String(count + 1)
    expect(addReply('z-missing', missingTurn, true)).toBe(1)
    db.prepare('DELETE FROM journal_slack_answer_presentations WHERE turn_item_id=?').run(
      missingTurn
    )
    await outbox.drain()
    expect(posted.at(-1)).toMatchObject({
      replyId: drainReplyId('z-missing'),
      answerDeliveryId: 'z-missing',
      text: SLACK_PRESENTATION_UNCONFIRMED
    })
    expect(posted.at(-1)?.presentation).toBeUndefined()
    expect(outbox.owed).toBe(count)

    const malformedJsonTurn = String(count + 2)
    const missingVisualTurn = String(count + 3)
    expect(addReply('z-malformed-json', malformedJsonTurn, true)).toBe(1)
    expect(addReply('z-malformed-no-visual', missingVisualTurn, true)).toBe(1)
    db.prepare(
      'UPDATE journal_slack_answer_presentations SET presentation_json=? WHERE turn_item_id=?'
    ).run('{', malformedJsonTurn)
    db.prepare(
      'UPDATE journal_slack_answer_presentations SET presentation_json=? WHERE turn_item_id=?'
    ).run(JSON.stringify({ v: 1, text: 'No visual here.' }), missingVisualTurn)
    expect(addReply('z-ordinary-after-malformed', 'ordinary-2')).toBe(1)
    prepare.mockClear()
    jsonParse.mockClear()
    returnedBodies = 0
    await outbox.drain()
    expect(prepare.mock.calls.filter(([sql]) => /\bpresentation_json\b/i.test(sql)).length).toBe(0)
    expect(jsonParse.mock.calls.length).toBe(0)
    expect(returnedBodies).toBe(0)
    expect(wakes).toBe(0)
    expect(posted.at(-1)).toMatchObject({
      answerDeliveryId: 'z-ordinary-after-malformed',
      text: 'An ordinary answer.'
    })
    expect(outbox.owed).toBe(count + 2)

    presentations = true
    generation++
    outbox.presentationTransportChanged()
    await outbox.drain()
    await outbox.drain()
    const recovered = posted.slice(3)
    expect(
      recovered
        .slice(0, count)
        .map((body) => [body.answerDeliveryId, body.replyId, body.presentation])
    ).toEqual(ids.map((id) => [id, drainReplyId(id), presentation]))
    expect(recovered.slice(count)).toEqual([
      expect.objectContaining({
        replyId: drainReplyId('z-malformed-json'),
        answerDeliveryId: 'z-malformed-json',
        text: SLACK_PRESENTATION_UNCONFIRMED
      }),
      expect.objectContaining({
        replyId: drainReplyId('z-malformed-no-visual'),
        answerDeliveryId: 'z-malformed-no-visual',
        text: SLACK_PRESENTATION_UNCONFIRMED
      })
    ])
    expect(recovered.slice(count).every((body) => body.presentation === undefined)).toBe(true)
    expect(largestPage).toBeLessThanOrEqual(200)
    expect(outbox.owed).toBe(0)
  }
)

it('discards an in-flight presence read across a route-generation change and preserves before-hello counting', async () => {
  const db = new Database(':memory:')
  onTestFinished(() => db.close())
  migrateJournalDomainSchema(db)
  const account = 'account'
  const turn = { sessionId: 'session', epoch: 'epoch', turnItemId: '1' }
  db.prepare(`INSERT INTO journal_items
    (session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,kind,lifecycle_state,payload_json)
    VALUES(?,?,?,1,1,1,0,0,'turn','running','{}')`).run(turn.sessionId, turn.epoch, turn.turnItemId)
  expect(prepareSlackAnswerPresentation(db, turn, presentation)).toBe(true)
  recordJournalConnectorReplies(db, turn, 'd1', false, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'What happened?' }],
    connectorDelivery: {
      account,
      deliveryId: 'd1',
      conversation: { source: 'slack', externalId: 'slack:T1:C1:1.2' }
    }
  })
  expect(
    fillJournalConnectorReplies(
      db,
      [
        {
          account,
          deliveryId: 'd1',
          answerDeliveryId: 'd1',
          turnItemId: turn.turnItemId,
          outcome: 'answered',
          prose: slackAnswerText(presentation),
          presentationTurn: turn
        }
      ],
      10
    )
  ).toBe(1)

  const posted: ConnectorReplyBody[] = []
  const modes: (boolean | 'presence' | undefined)[] = []
  let outboxCap: boolean | undefined = undefined
  let presentations = false
  let generation = 0
  let flipOnPresence = false
  const prepare = vi.spyOn(db, 'prepare')
  onTestFinished(() => prepare.mockRestore())
  const outbox = new ConnectorReplyOutbox(
    account,
    () => ({
      read: async (sessionId) => readJournalConnectorReplies(db, sessionId),
      readOwed: async (owner, after, limit, selection) => {
        modes.push(selection)
        const page = readOwedJournalConnectorReplies(db, owner, after, limit, selection)
        if (flipOnPresence && selection === 'presence') {
          flipOnPresence = false
          presentations = true
          generation++
        }
        return page
      },
      fillOutcomes: async () => false,
      sent: async (keys) => sentJournalConnectorReplies(db, keys, 11)
    }),
    {
      owed: () => {},
      wake: () => {},
      route: () => ({
        outbox: outboxCap,
        presentations,
        presentationGeneration: generation,
        client: {
          push: () => {},
          hostName: () => 'qa',
          post: async (body) => {
            posted.push(body)
            return { ok: true, value: null }
          }
        }
      })
    }
  )
  onTestFinished(() => outbox.retire())

  // Before hello: counts owed rows without reading bodies or sending.
  await outbox.drain()
  expect(outbox.owed).toBe(1)
  expect(posted).toEqual([])
  expect(modes).toEqual([false])
  expect(prepare.mock.calls.filter(([sql]) => /\bpresentation_json\b/i.test(sql)).length).toBe(0)

  // Known-unsupported read racing with capability becoming supported must reread before sending.
  outboxCap = false
  flipOnPresence = true
  await outbox.drain()
  expect(modes).toEqual([false, 'presence', true])
  expect(posted).toMatchObject([
    {
      replyId: drainReplyId('d1'),
      answerDeliveryId: 'd1',
      text: slackAnswerText(presentation),
      presentation
    }
  ])
  expect(outbox.owed).toBe(0)
})
