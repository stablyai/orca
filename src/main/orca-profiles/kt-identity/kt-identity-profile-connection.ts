import { hostname } from 'node:os'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import {
  setOrcaCloudSignInApproval,
  setOrcaCloudSignInLink
} from '../cloud-auth/profile-cloud-sign-in-progress'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'
import { signInWithKtIdentity } from './kt-identity-sign-in'

export function exchangeKtIdentityForProfile(input: {
  config: OrcaCloudAuthConfig
  attempt: number
  signal: AbortSignal
  openBrowser: (url: string) => Promise<void>
}): Promise<OrcaCloudSessionExchangeResponse> {
  return signInWithKtIdentity(input.config, {
    clientId: input.config.clientId,
    clientType: 'orca_desktop',
    deviceName: `Orca on ${hostname()}`.slice(0, 120),
    signal: input.signal,
    onPrompt: async (prompt) => {
      setOrcaCloudSignInLink(input.attempt, prompt.verificationUrl)
      setOrcaCloudSignInApproval(input.attempt, {
        userCode: prompt.userCode,
        expiresAt: prompt.expiresAt
      })
      await input.openBrowser(prompt.verificationUrl)
    }
  })
}
