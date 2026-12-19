import { describe, expect, it, vi } from 'vitest'
import { dispatchDelivery } from './connector-deliveries'
import { connectorDeliveryUnits } from './connector-delivery-batches'
import { fakeMachine, fakeSeam } from './fake-connector-seam.test-fixture'

const conversation = { source: 'slack', externalId: 'T1:C1:1800000000.000100:U0BOT' }
const send = (deliveryId: string, seq: number, extra: Record<string, unknown> = {}) => ({
  kind: 'send',
  deliveryId,
  seq,
  expiresAt: 1_900_000_000_000,
  conversation,
  text: 'look again',
  ...extra
})
const itemAnswer = (deliveryId: string, seq: number) => ({
  kind: 'item_answer',
  deliveryId,
  seq,
  expiresAt: 1_900_000_000_000,
  conversation: { source: 'slack', externalId: 'item-ask:item-1:10' },
  botId: 'bot-1',
  itemUid: 'item-1',
  cycle: 10,
  askEventId: 10,
  revision: 1,
  interactionId: 'view-1',
  originConversation: conversation,
  actor: { userId: 'U123', role: 'owner' },
  answer: { mode: 'structured', answers: [{ optionIndices: [0] }] }
})

describe('connectorDeliveryUnits', () => {
  // A resume's not_failed check guards only a turn it leads alone; joined to another send's turn,
  // or leading one others joined, its continue could run unchecked.
  it('never batches a resume with other sends', () => {
    const units = connectorDeliveryUnits(
      [send('a', 1), send('r', 2, { resume: { turnId: 1_800_000_001_000 } }), send('b', 3)],
      () => false
    )
    expect(
      units.map((unit) =>
        'batch' in unit
          ? unit.batch.map((delivery) => delivery.deliveryId)
          : typeof unit.raw === 'object' && unit.raw !== null && 'deliveryId' in unit.raw
            ? unit.raw.deliveryId
            : null
      )
    ).toEqual([['a'], 'r', ['b']])
  })

  it('keeps item_answer threadless without joining or breaking chat send batches', () => {
    const units = connectorDeliveryUnits(
      [send('a', 1), itemAnswer('ia', 2), send('b', 3)],
      () => false
    )
    expect(
      units.map((unit) =>
        'batch' in unit
          ? unit.batch.map((delivery) => delivery.deliveryId)
          : typeof unit.raw === 'object' && unit.raw !== null && 'deliveryId' in unit.raw
            ? unit.raw.deliveryId
            : null
      )
    ).toEqual([['a', 'b'], 'ia'])
  })

  it('keeps unsafe legacy item-ask choices unbatched alongside adjacent chat sends', () => {
    const units = connectorDeliveryUnits(
      [
        send('a', 1),
        send('legacy-bad', 2, { choice: { postId: 'item-ask-hashed123', index: 0 } }),
        send('b', 3)
      ],
      () => false
    )
    expect(
      units.map((unit) =>
        'batch' in unit
          ? unit.batch.map((delivery) => delivery.deliveryId)
          : typeof unit.raw === 'object' && unit.raw !== null && 'deliveryId' in unit.raw
            ? unit.raw.deliveryId
            : null
      )
    ).toEqual([['a'], 'legacy-bad', ['b']])
  })

  it('dispatches item_answer to machine.itemAnswer standalone without touching chat seam or mute', async () => {
    const fake = fakeSeam()
    const startSpy = vi.spyOn(fake.seam, 'start')
    const sendSpy = vi.spyOn(fake.seam, 'send')
    const answerSpy = vi.spyOn(fake.seam, 'answer')
    const cancelSpy = vi.spyOn(fake.seam, 'cancel')
    const threadMute = vi.fn()
    const itemAnswerHandler = vi.fn(async () => ({ outcome: 'accepted' as const }))
    const host = fakeMachine(() => null).conversationHost()

    const dispatched = dispatchDelivery(
      fake.seam,
      host,
      { runTrigger: vi.fn(), threadMute, itemAnswer: itemAnswerHandler },
      itemAnswer('ia-ok', 1),
      () => 60_000
    )
    expect(dispatched).not.toBeNull()
    expect(dispatched?.received).toBe(false)
    await expect(dispatched?.done).resolves.toEqual({ outcome: 'accepted' })
    expect(itemAnswerHandler).toHaveBeenCalledTimes(1)
    expect(startSpy).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
    expect(answerSpy).not.toHaveBeenCalled()
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(threadMute).not.toHaveBeenCalled()

    // Malformed item_answer payload (askEventId < cycle) fails closed as unsupported.
    const bad = dispatchDelivery(
      fake.seam,
      host,
      { runTrigger: vi.fn(), threadMute, itemAnswer: itemAnswerHandler },
      { ...itemAnswer('ia-bad', 2), cycle: 20, askEventId: 10 },
      () => 60_000
    )
    expect(bad?.received).toBe(false)
    await expect(bad?.done).resolves.toEqual({ outcome: 'unsupported' })
    expect(itemAnswerHandler).toHaveBeenCalledTimes(1)
  })

  it('fails closed as unsupported for item_answer without calling chat seam or mute handlers', async () => {
    const fake = fakeSeam()
    const startSpy = vi.spyOn(fake.seam, 'start')
    const sendSpy = vi.spyOn(fake.seam, 'send')
    const answerSpy = vi.spyOn(fake.seam, 'answer')
    const cancelSpy = vi.spyOn(fake.seam, 'cancel')
    const threadMute = vi.fn()
    const host = fakeMachine(() => null).conversationHost()

    const dispatched = dispatchDelivery(
      fake.seam,
      host,
      { runTrigger: vi.fn(), threadMute },
      itemAnswer('ia-1', 1),
      () => 60_000
    )
    expect(dispatched).not.toBeNull()
    expect(dispatched?.received).toBe(false)
    await expect(dispatched?.done).resolves.toEqual({ outcome: 'unsupported' })
    expect(startSpy).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
    expect(answerSpy).not.toHaveBeenCalled()
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(threadMute).not.toHaveBeenCalled()
  })
})
