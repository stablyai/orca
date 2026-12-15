// A teammate's offer-card decline goes through the real dispatcher, admission and bot store:
// decline succeeds and stays recorded on the teammate's bot copy, while accept/create and other
// bots are refused.
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

const ListedBot = z.looseObject({
  id: z.string(),
  offerAnswers: z
    .array(z.object({ cardId: z.string(), dismissed: z.literal(true).optional() }))
    .optional()
})

it('records a teammate’s decline and refuses accept/create offer calls at the server', async () => {
  const r = await rig()

  // Recording a decline via bots.update succeeds and survives in the teammate's own bots.list view.
  const updated = z.object({ bot: ListedBot }).parse(
    await r.call('mate-desk', 'bots.update', {
      botId: TEAMMATE.botId,
      updates: { offerAnswer: { cardId: 'offer-card-1', dismissed: true, claim: true } }
    })
  )
  expect(updated.bot.offerAnswers).toEqual([{ cardId: 'offer-card-1', dismissed: true }])

  const listed = z
    .object({ bots: z.array(ListedBot) })
    .parse(await r.call('mate-desk', 'bots.list', undefined))
  expect(listed.bots[0]?.offerAnswers).toEqual([{ cardId: 'offer-card-1', dismissed: true }])

  // Recording a sent answer for a non-create card (such as Google connect) still succeeds for a teammate,
  // while the teammate's bots.list view keeps sent choices stripped.
  await r.call('mate-desk', 'bots.update', {
    botId: TEAMMATE.botId,
    updates: {
      offerAnswer: {
        cardId: 'offer-google-1',
        sent: { chosen: ['mate@example.com'] },
        claim: true
      }
    }
  })
  const saved = r.profile.getBots().find((entry) => entry.id === TEAMMATE.botId)
  expect(saved?.offerAnswers).toContainEqual({
    cardId: 'offer-google-1',
    sent: { chosen: ['mate@example.com'] }
  })
  const afterGoogle = z
    .object({ bots: z.array(ListedBot) })
    .parse(await r.call('mate-desk', 'bots.list', undefined))
  expect(afterGoogle.bots[0]?.offerAnswers).toEqual([{ cardId: 'offer-card-1', dismissed: true }])

  // Non-decline bots.offer.answer is refused at the server.
  const acceptAnswer = await r.send('mate-desk', 'bots.offer.answer', {
    botId: TEAMMATE.botId,
    sessionId: 'mate-chat',
    text: 'Create bot'
  })
  expect(acceptAnswer.ok).toBe(false)
  if (!acceptAnswer.ok) {
    expect(acceptAnswer.error.code).toBe('invalid_argument')
  }

  // Another bot's bots.offer.answer is refused at admission.
  const otherBot = await r.send('mate-desk', 'bots.offer.answer', {
    botId: 'other-bot',
    sessionId: 'other-chat',
    text: 'Dismiss'
  })
  expect(otherBot.ok).toBe(false)
  if (!otherBot.ok) {
    expect(otherBot.error.code).toBe('not_found')
  }

  // Bot creation and remote offer methods stay refused for teammates.
  const reservation = {
    offer: { botId: TEAMMATE.botId, offerId: 'o1' },
    sourceInstallationId: 'a1111111-b111-4111-8111-111111111111',
    destinationInstallationId: 'a2222222-b222-4222-8222-222222222222',
    attemptId: 'a3333333-b333-4333-8333-333333333333',
    digest: '0'.repeat(64)
  }
  for (const [method, params] of [
    ['bots.create', { name: 'Ledger', agent: 'claude' }],
    ['bots.offer.reservation', { botId: TEAMMATE.botId, offerId: 'o1' }],
    [
      'bots.offer.reserve',
      {
        offer: { botId: TEAMMATE.botId, offerId: 'o1' },
        destinationInstallationId: reservation.destinationInstallationId,
        create: { name: 'Ledger', agent: 'claude' }
      }
    ],
    ['bots.offer.create', { reservation, create: { name: 'Ledger', agent: 'claude' } }],
    ['bots.offer.lookup', reservation],
    ['bots.offer.abandon', reservation],
    ['bots.offer.settle', { reservation, result: { state: 'created', botId: 'b2' } }]
  ] as const) {
    const reply = await r.send('mate-desk', method, params)
    expect(reply.ok, method).toBe(false)
    if (!reply.ok) {
      expect(reply.error.code, method).toBe('forbidden')
    }
  }
})
