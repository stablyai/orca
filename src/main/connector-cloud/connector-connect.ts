// "Connect in one trip" for Linear and GitHub: listen on 127.0.0.1, let the cloud send the browser
// through sign-in (and install), then redeem the one-time result it hands back to this computer.
import { randomBytes } from 'node:crypto'
import { serveLoopbackCallback } from '../orca-profiles/cloud-auth/loopback-callback'
import { orcaCallbackSuccessPage } from '../orca-profiles/cloud-auth/profile-cloud-callback-page'
import type { BotSlackResult } from '#shared/connector-bot-slack-contract'
import type {
  ConnectorLinkedAccount,
  ConnectorTripResult
} from '#shared/connectors/connector-connect-result'
import {
  CONNECT_ACCOUNT_CHANGED,
  CONNECT_REPLACED,
  type ConnectorConnectSource
} from '#shared/connectors/connector-cloud-contract'
import {
  CONNECTOR_CONNECT_CODE_PATTERN,
  CONNECTOR_CONNECT_LOOPBACK_PATH,
  type ConnectorConnectError,
  type ConnectorConnectRedeem
} from '../../../cloud/packages/connector-contract/src/connect-messages'
import {
  createConnectLoginKey,
  openConnectLogin,
  type ConnectLogin
} from '../../../cloud/packages/connector-contract/src/connect-login-seal'
import { englishTranslate } from '#shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { botsCloudClient } from './bots-cloud-client'

type ConnectClient = Pick<ReturnType<typeof botsCloudClient>, 'startConnect' | 'redeemConnect'>

// The life of the cloud's connect session and of its result code.
const CONNECT_TIMEOUT_MS = 10 * 60_000

const SOURCE_LABELS: Record<ConnectorConnectSource, string> = {
  linear: 'Linear',
  github: 'GitHub',
  slack: 'Slack',
  discord: 'Discord',
  teams: 'Microsoft Teams'
}

const EXPIRED: ConnectorConnectError = 'expired'

const FLOW_ERRORS = {
  timeout: EXPIRED,
  cancelled: 'cancelled',
  unavailable: 'loopback_unavailable',
  failed: 'failed'
} as const

type LoginKey = ReturnType<typeof createConnectLoginKey>
/** GitHub: the trip adds access, for the org or user login named if any. */
export type ConnectAddAccess = { workspace?: string }
/** The asking device signs in in its own browser and hands the result back here to redeem. */
export type ConnectReturnTo = 'client'
export type ClientLoopback = { port: number; nonce: string }
// Saves the person's own login a trip handed this computer (Linear), with whom it linked.
export type KeepConnectLogin = (
  login: ConnectLogin,
  linked: ConnectorConnectRedeem
) => void | Promise<void>

const running = new Map<
  ConnectorConnectSource,
  { controller: AbortController; startedBy?: string }
>()
// The cloud keeps an account's last start to arrive, whatever its source, so each waits for the one before to be answered.
let lastStart: Promise<unknown> = Promise.resolve()
// When a client-return trip stops accepting its result, and the key its login is sealed to; only
// such a trip redeems.
type Fallback = {
  until: number
  loginKey: LoginKey | null
  startedBy?: string
  ended: PromiseWithResolvers<ConnectorTripResult>
}
const fallbacks = new Map<ConnectorConnectSource, Fallback>()

/** `error`: why its result is no longer taken; null once it was redeemed. */
function endFallback(source: ConnectorConnectSource, error: string | null): void {
  const fallback = fallbacks.get(source)
  fallbacks.delete(source)
  fallback?.ended.resolve(error === null ? { ok: true, value: null } : { ok: false, error })
}

/** The end of the client-return trip `startedBy` waits on; null without one. */
export function connectorReturnEnd(
  source: ConnectorConnectSource,
  startedBy: string | undefined
): Promise<ConnectorTripResult> | null {
  const fallback = fallbacks.get(source)
  return fallback && fallback.startedBy === startedBy ? fallback.ended.promise : null
}

/** Who began the trips now running or awaiting their return, of any source: `startedBy`, or 'owner'. */
export function connectorTripStarters(): string[] {
  return [...running.values(), ...fallbacks.values()].map(({ startedBy }) => startedBy ?? 'owner')
}

/** Stops a trip still waiting on the browser; its listener closes and its "Open Orca" link is refused.
 *  Only a trip of `startedBy` (see connectConnector). */
export function cancelConnectorConnect(source: ConnectorConnectSource, startedBy?: string): void {
  const trip = running.get(source)
  if (trip?.startedBy === startedBy) {
    trip?.controller.abort()
  }
  if (fallbacks.get(source)?.startedBy === startedBy) {
    endFallback(source, FLOW_ERRORS.cancelled)
  }
}

/** The host signed in, out or to another account: every trip in flight ends, saying so. */
export function cancelConnectorConnectsForAccountChange(): void {
  for (const { controller } of running.values()) {
    controller.abort(CONNECT_ACCOUNT_CHANGED)
  }
  for (const source of fallbacks.keys()) {
    endFallback(source, CONNECT_ACCOUNT_CHANGED)
  }
}

// Opens and keeps the login the redeem carries, which only this computer's key opens; the
// renderer gets the link without it.
async function keptLogin(
  redeemed: BotSlackResult<ConnectorConnectRedeem>,
  loginKey: LoginKey | null,
  keepLogin: KeepConnectLogin | undefined
): Promise<BotSlackResult<ConnectorLinkedAccount>> {
  if (!redeemed.ok) {
    return redeemed
  }
  const { sealedLogin, ...linked } = redeemed.value
  const login = sealedLogin && loginKey ? openConnectLogin(loginKey, sealedLogin) : null
  if (login && keepLogin) {
    try {
      // Saved before the redeem reports success: an immediate status read or a quit must find it.
      await keepLogin(login, linked)
    } catch (error) {
      console.warn('[connector] could not save the Linear login', error)
      return { ok: false, error: FLOW_ERRORS.failed }
    }
  }
  return { ok: true, value: linked }
}

/** Redeems an "Open Orca" deep link or client-loopback result for an active client-return trip. */
export async function redeemConnectorFallback(
  source: ConnectorConnectSource,
  client: Pick<ConnectClient, 'redeemConnect'>,
  result: string,
  keepLogin?: KeepConnectLogin,
  startedBy?: string
): Promise<BotSlackResult<ConnectorLinkedAccount>> {
  const fallback = fallbacks.get(source)
  if (fallback && fallback.startedBy !== startedBy) {
    return { ok: false, error: EXPIRED }
  }
  if (!fallback || fallback.until <= Date.now()) {
    endFallback(source, EXPIRED)
    return { ok: false, error: EXPIRED }
  }
  const redeemed = await client.redeemConnect(source, result)
  // Cancelled or replaced meanwhile: a newer trip keeps its return, and its login is not overwritten.
  const current = fallbacks.get(source) === fallback
  if (redeemed.ok && current) {
    endFallback(source, null)
  }
  return await keptLogin(redeemed, fallback.loginKey, current ? keepLogin : undefined)
}

function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** A cloud or flow code as the renderer's copy knows them; anything else is a plain failure. */
function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  return /^[a-z_]{1,64}$/.test(message) ? message : FLOW_ERRORS.failed
}

/**
 * One trip: resolves with the linked account, or with null when no port could be opened and the trip
 * ends at "Open Orca" instead (that link is redeemed by `redeemConnect`). A newer trip cancels this one.
 */
export async function connectConnector(
  source: ConnectorConnectSource,
  client: ConnectClient,
  options: {
    switchAccount: boolean
    openExternal: (url: string) => Promise<void>
    // Also ask for the person's own login, sealed to a key this trip alone holds.
    keepLogin?: KeepConnectLogin
    addAccess?: ConnectAddAccess
    returnTo?: ConnectReturnTo
    clientLoopback?: ClientLoopback
    /** The teammate who began it, who alone may end it; none is the owner. */
    startedBy?: string
  }
): Promise<ConnectorTripResult> {
  const { startedBy } = options
  // Somebody else's goes on until this one has really started.
  cancelConnectorConnect(source, startedBy)
  const controller = new AbortController()
  running.set(source, { controller, startedBy })
  const nonce = base64Url(randomBytes(32))
  const loginKey = options.keepLogin ? createConnectLoginKey() : null
  let listening = false
  let fallback: Fallback | null = null
  const clearFallback = (error: string = FLOW_ERRORS.cancelled): void => {
    if (fallback && fallbacks.get(source) === fallback) {
      endFallback(source, error)
    }
  }

  const start = async (
    loopback: { port: number; nonce: string } | null,
    clientReturn = loopback === null
  ): Promise<void> => {
    const begun = lastStart.then(() => {
      // Cancelled or replaced while it waited: never sent.
      if (controller.signal.aborted) {
        throw new Error(FLOW_ERRORS.cancelled)
      }
      return client.startConnect(source, {
        loopback,
        switchAccount: options.switchAccount,
        ...(loginKey ? { loginKey: loginKey.publicKey } : {}),
        ...(options.addAccess ? { addAccess: options.addAccess } : {})
      })
    })
    lastStart = begun.catch(() => {})
    const started = await begun
    if (!started.ok) {
      throw new Error(started.error)
    }
    for (const [other, { startedBy: who }] of fallbacks) {
      if (who !== startedBy) {
        endFallback(other, CONNECT_REPLACED)
      }
    }
    // Cancelled while the cloud answered: no browser for a trip nobody waits on.
    if (controller.signal.aborted) {
      throw new Error(FLOW_ERRORS.cancelled)
    }
    if (clientReturn) {
      const until = Date.now() + CONNECT_TIMEOUT_MS
      fallback = { until, loginKey, startedBy, ended: Promise.withResolvers() }
      setTimeout(clearFallback, CONNECT_TIMEOUT_MS, EXPIRED).unref()
      fallbacks.set(source, fallback)
    }
    await options.openExternal(started.value.authorizeUrl)
  }

  if (options.returnTo === 'client') {
    // The calling device runs the browser and returns the result via its own loopback or "Open Orca".
    try {
      await start(options.clientLoopback ?? null, true)
      return { ok: true, value: null }
    } catch (error) {
      clearFallback()
      return { ok: false, error: errorCode(error) }
    } finally {
      if (running.get(source)?.controller === controller) {
        running.delete(source)
      }
    }
  }
  try {
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    const result = await serveLoopbackCallback<string>({
      path: CONNECTOR_CONNECT_LOOPBACK_PATH,
      timeoutMs: CONNECT_TIMEOUT_MS,
      signal: controller.signal,
      successPage: orcaCallbackSuccessPage(
        translate('connectors.callback.signedInToSource', 'Signed in to {{source}}', {
          source: SOURCE_LABELS[source]
        })
      ),
      errors: FLOW_ERRORS,
      read: (url) => {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        const code = url.searchParams.get('r')
        // Only this trip's nonce counts; probes and stale tabs leave the trip waiting.
        return url.searchParams.get('n') === nonce &&
          code !== null &&
          CONNECTOR_CONNECT_CODE_PATTERN.test(code)
          ? { kind: 'accept', value: code }
          : {
              kind: 'stray',
              message: translate(
                'auth.callback.notForThisOrca',
                'This sign-in is not for this Orca. Return to Orca and try again.'
              )
            }
      },
      onListening: (port) => {
        listening = true
        return start({ port, nonce })
      }
    })
    const redeemed = await client.redeemConnect(source, result)
    const keepLogin = controller.signal.aborted ? undefined : options.keepLogin
    return await keptLogin(redeemed, loginKey, keepLogin)
  } catch (error) {
    if (controller.signal.reason === CONNECT_ACCOUNT_CHANGED) {
      return { ok: false, error: CONNECT_ACCOUNT_CHANGED }
    }
    if (!listening && !controller.signal.aborted) {
      // No port on this computer: the trip ends at "Open Orca", whose link comes back as a deep link.
      try {
        await start(null)
        return { ok: true, value: null }
      } catch (fallbackError) {
        clearFallback()
        return { ok: false, error: errorCode(fallbackError) }
      }
    }
    return { ok: false, error: errorCode(error) }
  } finally {
    if (running.get(source)?.controller === controller) {
      running.delete(source)
    }
  }
}
