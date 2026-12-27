import { edgeReceiptSlot } from '@orca-cloud/push-contract/edge-host-slot'
import {
  EdgeReceiptAnswerSchema,
  type EdgeReceiptQuery
} from '@orca-cloud/push-contract/edge-link-messages'
import { deriveEdgeLinkKeys } from '@orca-cloud/push-contract/edge-session-token'
import { buildPushDelivery } from '../../push/src/delivery/push-delivery-message'
import { receiptRecipient } from '../../push/src/delivery/receipt-recipient'
import type { Env } from './env'
import type { SendResult } from './phone-lanes'
import { createProviderClients } from './provider-clients'
import type { ShardDevices } from './shard-devices'
import { shardForSlot } from './shard-directory'
import type { QueuedAlert } from './shard-state'

const RECEIPT_TIMEOUT_MS = 2000

const slow = async (ms: number): Promise<false> => {
  await scheduler.wait(ms)
  return false
}

export class AlertSender {
  private readonly providers: ReturnType<typeof createProviderClients>

  constructor(
    private readonly env: Env,
    private readonly devices: ShardDevices,
    post: Parameters<typeof createProviderClients>[1]
  ) {
    this.providers = createProviderClients(env, post)
  }

  async send(alert: QueuedAlert): Promise<SendResult> {
    let device = this.devices.get(alert.registrationId)
    if (!device || device.dead) {
      return { status: 'dead', reason: 'registration_unavailable' }
    }
    const { receipt } = alert
    const silent = alert.notification.sound === false
    // Another host already alerted this phone for the same event, and says so by its receipt.
    if (
      receipt &&
      receipt !== 'request' &&
      (await this.covered({
        receiptId: receipt,
        recipient: receiptRecipient(receipt, device),
        silent
      }))
    ) {
      return { status: 'covered' }
    }
    // The phone may have been unpaired, or registered a new token, during that question.
    device = this.devices.get(alert.registrationId)
    if (!device || device.dead) {
      return { status: 'dead', reason: 'registration_unavailable' }
    }
    const delivery = buildPushDelivery({ ...alert, hostFingerprint: alert.host })
    const outcome =
      device.platform === 'ios'
        ? await this.providers.apns.send(delivery, {
            token: device.token,
            apnsEnvironment: device.apnsEnvironment ?? 'production'
          })
        : await this.providers.fcm.send(delivery, { token: device.token })
    if (outcome.status === 'dead') {
      this.devices.markDead(device)
    }
    if (outcome.status !== 'sent') {
      const { status, reason } = outcome
      console.warn(
        JSON.stringify({
          event: 'orca_push_delivery_failed',
          platform: device.platform,
          status,
          reason,
          host: alert.host.slice(0, 4)
        })
      )
    }
    if (outcome.status !== 'sent' || receipt !== 'request') {
      return outcome
    }
    const { id, registrationId, expiresAt } = alert
    return {
      ...outcome,
      receipt: { id, registrationId, recipient: receiptRecipient(id, device), silent, expiresAt }
    }
  }

  // Unknown or unreachable means not covered: a second alert is better than none.
  private async covered(query: EdgeReceiptQuery): Promise<boolean> {
    try {
      const slot = edgeReceiptSlot(query.receiptId)
      if (slot !== null) {
        return await Promise.race([
          shardForSlot(this.env, slot).covers(query),
          slow(RECEIPT_TIMEOUT_MS)
        ])
      }
      const { internalBearer } = await deriveEdgeLinkKeys(this.env.EDGE_LINK_SECRET)
      const response = await fetch(`${this.env.GATEWAY_ORIGIN}/internal/receipts/covers`, {
        method: 'POST',
        headers: { authorization: `Bearer ${internalBearer}`, 'content-type': 'application/json' },
        body: JSON.stringify(query),
        signal: AbortSignal.timeout(RECEIPT_TIMEOUT_MS)
      })
      return response.ok && EdgeReceiptAnswerSchema.parse(await response.json()).covered
    } catch {
      return false
    }
  }
}
