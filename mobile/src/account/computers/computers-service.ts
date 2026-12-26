import type * as z from 'zod'
import { openComputerCode } from '../../../../src/shared/bots/sharing/bot-team-share-seal'
import {
  ComputerOpenAskedSchema,
  computerOpenPath,
  ComputerOpenStateSchema,
  ComputersSchema,
  type ComputerOpenAsk,
  type ListedComputer
} from '../../../../src/shared/connector-computer-contract'
import { CONNECTOR_PATHS } from '../../../../src/shared/connectors/connector-cloud-paths'
import type { PairingOffer } from '../../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { resolveMobileDeviceLabel } from '../../host-credentials/mobile-device-label'
import { decodePairingUrl } from '../../pairing/pairing'
import { decodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { MOBILE_PAIRED_E2EE_PRIMITIVES } from '../../transport/encryption/mobile-paired-e2ee-primitives'
import type { PhoneAccount, PhoneToken } from '../phone-account'
import { askService, type ServiceAnswer } from '../service-request'

// The service holds a wait for 15 s.
const WAIT_TIMEOUT_MS = 25_000
const POLL_PAUSE_MS = 1_000
const BUSY_PAUSE_MS = 10_000

/** `company-rule`: the computer's company allows no phone. `failed`: trying again may help. */
export type OpenRefusal = 'company-rule' | 'signed-out' | 'unreachable' | 'cancelled' | 'failed'

type Tokens = Pick<PhoneAccount, 'freshToken'>
type Token = Extract<PhoneToken, { status: 'ok' }>
/** Reasons a newer token and pass can cure; a removed phone learns from it that it is signed out. */
const RENEWABLE: readonly string[] = ['bad_pass', 'pass_expired', 'phone_removed']

/** Null when the list could not be had, whatever the reason: never the same as an empty one. */
export async function listComputers(
  serviceUrl: string,
  account: Tokens
): Promise<ListedComputer[] | null> {
  let token = await account.freshToken()
  for (let tries = 0; tries < 2 && token.status === 'ok'; tries++) {
    const { accessToken } = token
    const { status, body } = await askService(serviceUrl + CONNECTOR_PATHS.computers, {
      accessToken
    })
    if (status !== 401) {
      return (status === 200 && ComputersSchema.safeParse(body).data?.computers) || null
    }
    token = await account.freshToken(accessToken)
  }
  return null
}

/** The computer's own pairing code, asked for as long as `signal` lets it: a computer that is off answers once it is back. */
export async function askForCode(
  serviceUrl: string,
  account: Tokens,
  computerId: string,
  signal: AbortSignal
): Promise<PairingOffer | OpenRefusal> {
  let refusedToken: string | undefined
  while (!signal.aborted) {
    const token = await account.freshToken(refusedToken)
    if (token.status !== 'ok') {
      return token.status === 'signed-out' ? 'signed-out' : 'unreachable'
    }
    const answer = await askOnce(serviceUrl, token, computerId, signal)
    if (signal.aborted) {
      break
    }
    if (answer === 'renew' && refusedToken === undefined) {
      refusedToken = token.accessToken
    } else if (answer === 'busy' || answer === 'expired') {
      refusedToken = undefined
      await pause(answer === 'busy' ? BUSY_PAUSE_MS : 0, signal)
    } else {
      return answer === 'renew' ? 'failed' : answer
    }
  }
  return 'cancelled'
}

async function askOnce(
  serviceUrl: string,
  { accessToken, phoneKey, phonePass }: Token,
  computerId: string,
  signal: AbortSignal
): Promise<PairingOffer | OpenRefusal | 'busy' | 'renew' | 'expired'> {
  const ask: ComputerOpenAsk = {
    v: 1,
    sealKey: phoneKey.publicKeyB64,
    phonePass: phonePass?.token,
    deviceName: resolveMobileDeviceLabel()
  }
  const path = `${CONNECTOR_PATHS.computers}/${encodeURIComponent(computerId)}/open`
  const asked = await askService(serviceUrl + path, { body: ask, accessToken, signal })
  const request = read(asked, ComputerOpenAskedSchema)
  if (!request) {
    return withoutAnswer(asked)
  }
  const { requestId } = request
  while (!signal.aborted) {
    const url = `${serviceUrl}${computerOpenPath(requestId)}?wait=1`
    const waited = await askService(url, { accessToken, signal, timeoutMs: WAIT_TIMEOUT_MS })
    const state = read(waited, ComputerOpenStateSchema)
    if (!state) {
      return withoutAnswer(waited)
    }
    if (state.state === 'opened') {
      const code = openComputerCode(MOBILE_PAIRED_E2EE_PRIMITIVES, {
        sealSecretKey: decodeBase64Bytes(phoneKey.secretKeyB64),
        sealed: state.sealedCode,
        requestId
      })
      return (code && decodePairingUrl(code)) || 'failed'
    }
    if (state.state === 'refused') {
      return refusal(state.reason)
    }
    // The service answers at once when it holds another wait of this phone.
    await pause(POLL_PAUSE_MS, signal)
  }
  return 'cancelled'
}

function refusal(reason: string): 'company-rule' | 'expired' | 'renew' | 'failed' {
  if (reason === 'company_rule') {
    return 'company-rule'
  }
  return reason === 'expired' ? 'expired' : RENEWABLE.includes(reason) ? 'renew' : 'failed'
}

function withoutAnswer({ status }: ServiceAnswer): 'unreachable' | 'renew' | 'busy' | 'failed' {
  if (status === null) {
    return 'unreachable'
  }
  return status === 401 ? 'renew' : status === 429 ? 'busy' : 'failed'
}

function read<T>({ status, body }: ServiceAnswer, schema: z.ZodType<T>): T | undefined {
  return status === 200 || status === 202 ? schema.safeParse(body).data : undefined
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })
}
