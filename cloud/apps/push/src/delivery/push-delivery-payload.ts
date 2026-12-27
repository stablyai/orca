import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import type { AlertIdKey } from './alert-id-key.js'
import { collapseIdFor } from './push-delivery-message.js'

// `sealedId` is the encrypted collapse ID. Rows of earlier revisions have the alert's own IDs instead.
export type PushDeliveryPayload = PushNotification & { receipt?: string; sealedId?: string }

const GENERAL_BODIES = {
  finished: 'New reply. Open Orca to view.',
  'needs-input': 'An agent needs your attention. Open Orca to view.'
}

// All the database gets of an alert. A host's text can quote a chat, the title too: for a workspace
// without a name it can be the terminal's. Its IDs name folders, hosts and automations.
export function savedPayload(
  notification: PushDeliveryPayload,
  collapseId: string,
  ids: AlertIdKey
): PushDeliveryPayload {
  const { notificationSeq, notificationEpoch, source, sound, kind, agentState, receipt } =
    notification
  return {
    notificationSeq,
    notificationEpoch,
    source,
    ...(sound !== undefined && { sound }),
    ...(kind && { kind }),
    agentState,
    title: 'Orca',
    body: agentState ? GENERAL_BODIES[agentState] : 'New notification. Open Orca to view.',
    ...(receipt && { receipt }),
    sealedId: ids.seal(collapseId)
  }
}

export function savedCollapseId(
  payload: PushDeliveryPayload,
  host: string,
  ids: AlertIdKey
): string {
  return (payload.sealedId && ids.open(payload.sealedId)) || collapseIdFor(payload, host)
}

export function parsePushDeliveryPayload(payload: string): PushDeliveryPayload {
  const value: unknown = JSON.parse(payload)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid_push_delivery_payload')
  }
  return value as PushDeliveryPayload
}
