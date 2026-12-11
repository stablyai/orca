import type { OrcaAccountApprovalPrompt } from '../../../shared/orca-account-server-sign-in'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import { OrcaCloudRequestError } from '../cloud-auth/orca-cloud-request-error'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import {
  createKtIdentityChallenge,
  exchangeKtIdentityChallenge,
  getKtIdentityChallenge,
  readKtIdentityAccount,
  revokeKtIdentityDeviceSession,
  type KtIdentityChallenge
} from './kt-identity-client'
import { exchangeFromKtIdentity } from './kt-identity-session'

export type KtIdentitySignInOptions = {
  clientId: string
  clientType: 'orca_desktop' | 'orca_server'
  deviceName: string
  requestedAccountHint?: string
  preferredOrgId?: string
  signal?: AbortSignal
  onPrompt: (prompt: OrcaAccountApprovalPrompt) => void | Promise<void>
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted)
      resolve()
    }, ms)
    const aborted = (): void => {
      clearTimeout(timer)
      reject(new Error('KT Identity sign-in was cancelled.'))
    }
    signal?.addEventListener('abort', aborted, { once: true })
  })
}

async function waitForApproval(
  config: OrcaCloudAuthConfig,
  challenge: KtIdentityChallenge,
  signal?: AbortSignal
): Promise<void> {
  while (Date.now() < challenge.expiresAt) {
    signal?.throwIfAborted()
    try {
      const status = await getKtIdentityChallenge(config, challenge.sessionId, signal)
      if (status.userCode !== challenge.userCode) {
        throw new Error('KT Identity returned a different sign-in request. Start again.')
      }
      if (status.status === 'approved') {
        return
      }
      if (status.status === 'denied' || status.status === 'expired') {
        throw new Error(`KT Identity sign-in was ${status.status}. Start again.`)
      }
      if (status.status !== 'pending') {
        throw new Error('KT Identity sign-in is no longer available. Start again.')
      }
    } catch (error) {
      if (error instanceof OrcaCloudRequestError && error.statusCode < 500) {
        throw error
      }
      if (error instanceof Error && error.message.startsWith('KT Identity')) {
        throw error
      }
    }
    await delay(Math.max(challenge.intervalSeconds * 1000, 1), signal)
  }
  throw new Error('KT Identity sign-in expired. Start again.')
}

export async function signInWithKtIdentity(
  config: OrcaCloudAuthConfig,
  options: KtIdentitySignInOptions
): Promise<OrcaCloudSessionExchangeResponse> {
  const challenge = await createKtIdentityChallenge(config, options)
  await options.onPrompt({
    kind: 'approve-in-browser',
    verificationUrl: challenge.verificationUrl,
    userCode: challenge.userCode,
    machineLabel: options.deviceName,
    expiresAt: challenge.expiresAt
  })
  await waitForApproval(config, challenge, options.signal)
  const tokens = await exchangeKtIdentityChallenge(config, challenge, options)
  try {
    return await exchangeFromKtIdentity(config, tokens, {
      preferredOrgId: options.preferredOrgId,
      signal: options.signal
    })
  } catch (error) {
    await revokeKtIdentityDeviceSession(config, tokens.accessToken, tokens.deviceSessionId).catch(
      () => undefined
    )
    throw error
  }
}

export async function createKtIdentityProfile(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  args: { orgId?: string; name?: string },
  openBrowser?: (url: string) => Promise<void>
): Promise<OrcaCloudSessionExchangeResponse> {
  if (!openBrowser) {
    throw new Error(
      'Creating a KT Orca profile needs a browser to confirm its separate device session.'
    )
  }
  const account = await readKtIdentityAccount(config, session.accessToken)
  return signInWithKtIdentity(config, {
    clientId: config.clientId,
    clientType: 'orca_desktop',
    deviceName:
      `Orca profile ${args.name?.trim() || account.displayName || account.accountNo}`.slice(0, 120),
    requestedAccountHint: account.accountNo,
    preferredOrgId: args.orgId,
    onPrompt: (prompt) => openBrowser(prompt.verificationUrl)
  })
}
