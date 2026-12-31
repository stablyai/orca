import * as z from 'zod'
import type { ConnectorRuntimeKind } from '../connector-cloud/connector-machine'
import { displayText } from '../connector-cloud/connector-places'
import { requestWithSignIn, type SignInCall } from '../connector-cloud/connector-invite-wake'
import { cloudSessionFetch } from '../network/main-session-fetch'
import type { getOrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { AccountPhonesStore } from './account-phones-store'
import { phoneSignOutUrl } from './leave-account'
import { SignedInPhones } from './signed-in-phones'
import { PhoneAccountAccess } from './phone-account-access'
import { PhonePassVerifier } from './phone-pass-verifier'
import { TeammatePhones } from './teammate-phones'
import { tellComputerKey } from './this-computer-key'

const SIGN_OUT_TIMEOUT_MS = 5_000

/** Tells the sign-in service that a phone opened this computer, which emails the person once; true
 *  once that needs no more. */
export async function reportPhoneOpened(
  call: SignInCall,
  origin: string,
  phone: { sessionId: string; computerName: string },
  fetchImpl: typeof globalThis.fetch = cloudSessionFetch
): Promise<boolean> {
  const { result } = await requestWithSignIn({
    method: 'POST',
    call,
    url: `${origin}/v1/desktop/auth/phone-opened`,
    body: { ...phone, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    schema: z.object({ done: z.boolean() }),
    fetchImpl
  })
  return result.ok && result.value.done
}

/** Asks the sign-in service to end a phone's sign-in, as this computer's own; true once it has ended. */
export async function signOutPhone(
  call: SignInCall,
  origin: string,
  sessionId: string,
  fetchImpl: typeof globalThis.fetch = cloudSessionFetch
): Promise<boolean> {
  const { result } = await requestWithSignIn({
    method: 'POST',
    call,
    url: phoneSignOutUrl(origin, sessionId),
    schema: z.unknown(),
    fetchImpl,
    timeoutMs: SIGN_OUT_TIMEOUT_MS
  })
  return result.ok || (result.status === 404 && result.error === 'session_not_found')
}

/** This host's access for phones signed in to its account; null without Orca Cloud. */
export function createPhoneAccountAccess(
  runtime: OrcaRuntimeService,
  kind: ConnectorRuntimeKind,
  authConfig: ReturnType<typeof getOrcaCloudAuthConfig>,
  userDataPath: string,
  linkedAccount: () => string | null
): PhoneAccountAccess | null {
  const cloud = runtime.parts.bots.getConnectorCloud()
  if (!cloud || !authConfig.configured) {
    return null
  }
  const origin = authConfig.config.apiBaseUrl
  const asThisSignIn: SignInCall = async (operation) =>
    (await runtime.parts.bots.botCloudAuth?.((token) => operation(token))) ?? {
      status: 'reconnect-required'
    }
  const passes = new PhonePassVerifier({ origin, fetchImpl: cloudSessionFetch })
  return new PhoneAccountAccess({
    cloud,
    kind,
    computer: () => {
      const publicKey = runtime.parts.host.botShareDevices?.getE2EEPublicKey()
      const name = displayText(runtime.parts.host.readMachineName())
      return publicKey && name ? { name, platform: process.platform, publicKey } : null
    },
    onComputerReady: (listener) => runtime.parts.bots.onBotShareHostKeyReady(listener),
    keyTold: () => tellComputerKey(runtime.parts.bots.botCloudAuth),
    passes,
    teammates: new TeammatePhones({
      passes,
      endPhones: (ended) => runtime.parts.host.botShareDevices?.endTeammatePhones(ended)
    }),
    linkedAccount,
    phones: new SignedInPhones({
      store: new AccountPhonesStore(userDataPath),
      signedInAccount: cloud.signedInAccount,
      reportOpened: (sessionId) =>
        reportPhoneOpened(asThisSignIn, origin, {
          sessionId,
          computerName: displayText(runtime.parts.host.readMachineName())
        }),
      signOutPhone: (sessionId) => signOutPhone(asThisSignIn, origin, sessionId),
      endPhones: (removed) => runtime.parts.host.botShareDevices?.endAccountPhones(removed),
      forgetPhones: (kept) => runtime.parts.host.botShareDevices?.forgetAccountPhones(kept)
    }),
    mintCode: async (deviceName, pass) =>
      await runtime.parts.host.botShareDevices?.createAccountPhoneOffer(deviceName, pass),
    endPhones: () => runtime.parts.host.botShareDevices?.endAccountPhones(),
    discardCode: (deviceId) =>
      runtime.parts.host.botShareDevices?.discardPendingMobilePairingDevice(deviceId)
  })
}
