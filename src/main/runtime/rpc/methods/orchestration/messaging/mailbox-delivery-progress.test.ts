import { describe, expect, it } from 'vitest'
import { buildDeliveryProgress } from '../../../../../../shared/orchestration/mailbox/orchestration-check-output'
import type { MailboxDeliveryBatch } from '../../../../orchestration/db/messages/role-mailbox-delivery'
import { acknowledgedOnlyReceipt, deliveryReceipt } from './mailbox-message-receipt'

describe('mailbox deliveryProgress separation (#21993)', () => {
  it('marks deliveryReceipt with a batch as acknowledged/consumed only, never acted/verified/released', () => {
    const batch = {
      delivery: {
        id: 'del_1',
        run_id: 'run_1',
        mailbox_handle: 'run:run_1',
        consumer_generation: 1,
        message_ids: '[]',
        status: 'acknowledged',
        created_at: '2026-12-22T00:00:00Z',
        acknowledged_at: '2026-12-22T00:00:01Z'
      },
      messages: [],
      replayed: false
    } as unknown as MailboxDeliveryBatch

    const receipt = deliveryReceipt({
      mailbox: { runId: 'run_1' },
      batch,
      acknowledged: undefined,
      format: false
    }) as {
      deliveryAcknowledged?: boolean
      deliveryProgress?: ReturnType<typeof buildDeliveryProgress>
    }

    expect(receipt.deliveryAcknowledged).toBe(true)
    expect(receipt.deliveryProgress).toEqual({
      stage: 'acknowledged',
      consumed: true,
      acted: false,
      verified: false,
      released: false,
      proofScope: 'delivery_consumed_only'
    })
  })

  it('marks acknowledgedOnlyReceipt with deliveryProgress keeping acted/verified/released false', () => {
    const receipt = acknowledgedOnlyReceipt({ runId: 'run_1' }, 'del_2')
    expect(receipt.deliveryProgress).toEqual({
      stage: 'acknowledged',
      consumed: true,
      acted: false,
      verified: false,
      released: false,
      proofScope: 'delivery_consumed_only'
    })
  })

  it('negative control: unacknowledged/empty receipt never claims consumed, acted, verified, or released', () => {
    const unacked = buildDeliveryProgress(false)
    expect(unacked).toEqual({
      stage: 'delivered',
      consumed: false,
      acted: false,
      verified: false,
      released: false,
      proofScope: 'delivery_consumed_only'
    })

    const empty = deliveryReceipt({
      mailbox: { runId: 'run_1' },
      batch: undefined,
      acknowledged: undefined,
      format: false
    }) as {
      deliveryAcknowledged?: boolean
      deliveryProgress?: unknown
    }
    expect(empty.deliveryAcknowledged).toBeUndefined()
    expect(empty.deliveryProgress).toBeUndefined()
  })
})
