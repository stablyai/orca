import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getPresentStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { PAIRING_OFFER_CREATOR_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/pairing/pairing-offer-creator-capability'
import {
  PAIRING_CREATE_OFFER_METHOD,
  PAIRING_OFFER_MAX_LIFETIME_MS,
  PAIRING_OFFER_MIN_LIFETIME_MS,
  type PairingCreateOfferParams,
  type PairingCreateOfferResult
} from '../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import {
  PAIRING_LIST_DEVICES_METHOD,
  PAIRING_REVOKE_DEVICE_METHOD,
  type PairingListDevicesResult
} from '../../shared/remote-runtime/pairing/pairing-device-admin-contract'
import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'

/** The terminal this runs in, so a link minted from a paired client's terminal goes when that client is revoked. */
async function callerTerminal(
  client: RuntimeClient
): Promise<Pick<PairingCreateOfferParams, 'callerTerminalHandle'>> {
  const handle = process.env.ORCA_TERMINAL_HANDLE
  if (!handle) {
    return {}
  }
  const status = await client.call('status.get')
  return status.result.capabilities?.includes(PAIRING_OFFER_CREATOR_RUNTIME_CAPABILITY)
    ? { callerTerminalHandle: handle }
    : {}
}

/** Milliseconds in "10m", "2h" or "1h30m". */
function parseOfferLifetime(raw: string): number {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?$/i.exec(raw.trim())
  const ms = (Number(match?.[1] ?? 0) * 60 + Number(match?.[2] ?? 0)) * 60_000
  if (!match || ms < PAIRING_OFFER_MIN_LIFETIME_MS || ms > PAIRING_OFFER_MAX_LIFETIME_MS) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--expires takes a length like 10m, 2h or 1h30m, from 1m to 168h'
    )
  }
  return ms
}

export function formatPairingOffer(offer: PairingCreateOfferResult): string {
  if (!offer.available) {
    const cause = offer.relayFailure ? `: ${offer.relayFailure.code}` : ''
    return `Pairing is unavailable (${offer.reason}${cause}). ${offer.guidance}`
  }
  const lines: string[] = []
  if (offer.scope === 'mobile') {
    if (offer.qr) {
      lines.push(offer.qr.trimEnd(), '')
    }
    lines.push('Scan with Orca Mobile (Pair), or paste this link:', offer.pairingUrl)
  } else {
    lines.push(
      'Paste this link in Orca: Settings → Remote Orca Servers → Add Server.',
      offer.pairingUrl
    )
    if (offer.webClientUrl) {
      lines.push('', 'Or open it in a browser:', offer.webClientUrl)
    }
  }
  if (offer.endpoint) {
    lines.push('', `The client will connect to ${offer.endpoint}.`)
  }
  if (offer.offerExpiresAt) {
    lines.push(
      `It expires at ${new Date(offer.offerExpiresAt).toISOString()} unless a client pairs with it first.`
    )
  }
  lines.push('Treat the link like a password: it grants access to this Orca.')
  return lines.join('\n')
}

function formatPairingDevices({ devices }: PairingListDevicesResult): string {
  if (devices.length === 0) {
    return 'No paired devices or access links.'
  }
  return devices
    .map(({ deviceId, name, scope, pairedAt, lastSeenAt, signedIn }) => {
      const mobile = signedIn ? 'Mobile, signed in to Orca' : 'Mobile'
      const kind = scope === 'mobile' ? mobile : 'Remote Orca'
      const label = escapeTerminalControlCharacters(name, true)
      const id = escapeTerminalControlCharacters(deviceId, true)
      const created = new Date(pairedAt).toJSON() ?? 'Unknown'
      const seen = lastSeenAt === null ? 'Never' : (new Date(lastSeenAt).toJSON() ?? 'Unknown')
      return `${id}  ${label} (${kind})  ${lastSeenAt === null ? 'Created' : 'Paired'} ${created}  Last seen ${seen}`
    })
    .join('\n')
}

function requirePairingOwner(client: RuntimeClient): void {
  if (client.isRemote) {
    throw new RuntimeClientError(
      'forbidden',
      'Run this command in a shell on the server as the user running Orca. An SSH shell works. Use --environment local on the server to override a paired selection.'
    )
  }
}

export const PAIR_HANDLERS: Record<string, CommandHandler> = {
  pair: async ({ client, flags, json }) => {
    const mobile = flags.get('mobile') === true
    if (flags.get('relay') === true && !mobile) {
      throw new RuntimeClientError('invalid_argument', '--relay applies only with --mobile')
    }
    if (flags.get('grant-desktop-control') === true && mobile) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--grant-desktop-control applies only to an access link, not --mobile'
      )
    }
    const expires = getPresentStringFlag(flags, 'expires')
    const expiresInMs = expires === undefined ? undefined : parseOfferLifetime(expires)
    requirePairingOwner(client)
    const params: PairingCreateOfferParams = {
      scope: mobile ? 'mobile' : 'runtime',
      address: getOptionalStringFlag(flags, 'address'),
      relay: flags.get('relay') === true,
      grantDesktopControl: flags.get('grant-desktop-control') === true,
      rotate: flags.get('rotate') === true,
      ...(expiresInMs === undefined ? {} : { expiresInMs }),
      ...(await callerTerminal(client))
    }
    const response = await client.call(PAIRING_CREATE_OFFER_METHOD, params)
    printResult(response, json, formatPairingOffer)
    if (!response.result.available) {
      process.exitCode = 1
    }
  },
  'pair mobile': async ({ client, flags, json }) => {
    if (client.isRemote) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Run `orca pair mobile [target-host]` against your local Orca desktop (with --environment local) so the QR opens on screen.'
      )
    }
    const targetHost = getOptionalStringFlag(flags, 'target-host')?.trim() || undefined
    const response = await client.call(
      'desktop.openMobilePairing',
      targetHost ? { environmentId: targetHost } : {}
    )
    printResult(response, json, ({ opened, host: openedHost }) =>
      opened
        ? `Opened Settings → Mobile in Orca desktop for ${escapeTerminalControlCharacters(openedHost, true)}. Scan the QR code shown on screen.`
        : 'Orca desktop window is not open. Open Orca desktop and go to Settings → Mobile.'
    )
    if (!response.result.opened) {
      process.exitCode = 1
    }
  },
  'pair devices': async ({ client, json }) => {
    requirePairingOwner(client)
    const response = await client.call(PAIRING_LIST_DEVICES_METHOD)
    printResult(response, json, formatPairingDevices)
  },
  'pair revoke': async ({ client, flags, json }) => {
    const deviceId = getOptionalStringFlag(flags, 'device-id')
    if (!deviceId) {
      throw new RuntimeClientError('invalid_argument', 'Usage: orca pair revoke <id>')
    }
    requirePairingOwner(client)
    const response = await client.call(PAIRING_REVOKE_DEVICE_METHOD, {
      deviceId
    })
    if (response.result.status === 'not_found') {
      throw new RuntimeClientError(
        'device_not_found',
        'No device or access link has that ID. Run `orca pair devices` to list IDs.'
      )
    }
    if (response.result.status === 'cleanup_failed') {
      throw new RuntimeClientError(
        'device_revoke_failed',
        'Could not finish revoking access. Retry the command.'
      )
    }
    printResult(
      response,
      json,
      () => `Revoked access for ${escapeTerminalControlCharacters(deviceId, true)}.`
    )
  }
}
