import { createHash } from 'node:crypto'
import type {
  ApnsEnvironment,
  PushPlatform
} from '@orca-cloud/push-contract/device-registration-messages'

type Recipient = {
  platform: PushPlatform
  apnsEnvironment?: ApnsEnvironment | undefined
  token: string
}

// What a receipt proves: this alert reached this phone. Several hosts can hold the same phone.
export function receiptRecipient(id: string, device: Recipient): string {
  const environment =
    device.platform === 'ios' ? (device.apnsEnvironment ?? 'production') : undefined
  return createHash('sha256')
    .update(JSON.stringify([id, device.platform, environment, device.token]))
    .digest('hex')
}
