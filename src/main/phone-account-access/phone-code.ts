import type {
  ComputerOpenAnswer,
  PendingComputerOpen
} from '../../shared/connector-computer-contract'
import { sealComputerCode } from '../../shared/bots/sharing/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import type { PhoneAccountAccessDeps } from './phone-account-access'
import type { PhonePass } from './phone-pass-verifier'

export type MadeCode = {
  answer: ComputerOpenAnswer
  deviceId: string
  /** The key it is sealed to: no other phone gets it, whatever request Orca Cloud lists it under. */
  phoneKey: string
  expiresAt: number
  /** Whether the cloud took it; unknown when its reply was lost. */
  taken: boolean | 'unknown'
}

/** The code for one phone, sealed to it; null when none could be made. */
export async function makePhoneCode(
  deps: Pick<PhoneAccountAccessDeps, 'mintCode' | 'discardCode'>,
  request: PendingComputerOpen,
  pass: PhonePass
): Promise<MadeCode | null> {
  let deviceId: string | null = null
  try {
    const offer = await deps.mintCode(request.deviceName, pass)
    if (!offer?.available) {
      return null
    }
    deviceId = offer.deviceId
    const sealedCode = sealComputerCode(NODE_PAIRED_E2EE_PRIMITIVES, {
      sealKey: pass.phoneKey,
      code: { v: 1, requestId: request.requestId, pairingUrl: offer.pairingUrl }
    })
    return {
      answer: { v: 1, state: 'opened', sealedCode },
      deviceId,
      phoneKey: pass.phoneKey,
      expiresAt: request.expiresAt,
      taken: false
    }
  } catch (error) {
    console.warn('[phone-access] could not make a code for a phone', error)
    if (deviceId) {
      deps.discardCode(deviceId)
    }
    return null
  }
}
