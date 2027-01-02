import { requireOptionalNativeModule } from 'expo-modules-core'
import type { PhoneSshIdentity, PhoneSshProof } from '#shared/rpc-contract/ssh/phone-ssh'

export type EnrolledPhone = PhoneSshIdentity & { fingerprint: string }
type Challenge = PhoneSshProof &
  Pick<PhoneSshIdentity, 'destination' | 'publicKey'> & { expiresAt: number }

export type PhoneSigner = {
  enroll(binding: string, destination: string, hostKey: string): Promise<EnrolledPhone>
  load(binding: string): Promise<EnrolledPhone | null>
  remove(binding: string): Promise<void>
  verify(binding: string, challenge: Challenge): Promise<void>
  approve(binding: string, challenge: Challenge, reason: string): Promise<string>
}

export const phoneSigner = requireOptionalNativeModule<PhoneSigner>('OrcaPhoneSsh')
