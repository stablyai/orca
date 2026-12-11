import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { PAIRING_OFFER_CREATOR_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/pairing/pairing-offer-creator-capability'
import {
  PAIRING_CREATE_OFFER_METHOD,
  type PairingCreateOfferParams,
  type PairingCreateOfferResult
} from '../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import {
  TURN_SENDER_METHOD,
  type TurnSenderResult
} from '../../shared/remote-runtime/pairing/turn-sender-contract'
import {
  PAIRING_LIST_DEVICES_METHOD,
  PAIRING_REVOKE_DEVICE_METHOD,
  type PairingListDevicesResult,
  type PairingRevokeDeviceResult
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
  const status = await client.call<RuntimeStatus>('status.get')
  return status.result.capabilities?.includes(PAIRING_OFFER_CREATOR_RUNTIME_CAPABILITY)
    ? { callerTerminalHandle: handle }
    : {}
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
  lines.push('Treat the link like a password: it grants access to this Orca.')
  return lines.join('\n')
}

function formatPairingDevices({ devices }: PairingListDevicesResult): string {
  if (devices.length === 0) {
    return 'No paired devices or access links.'
  }
  return devices
    .map(({ deviceId, name, scope, pairedAt, lastSeenAt }) => {
      const kind = scope === 'mobile' ? 'Mobile' : 'Remote Orca'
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

async function revokePairedDevice(client: RuntimeClient, deviceId: string) {
  requirePairingOwner(client)
  return client.call<PairingRevokeDeviceResult>(PAIRING_REVOKE_DEVICE_METHOD, { deviceId })
}

export const PAIR_HANDLERS: Record<string, CommandHandler> = {
  pair: async ({ client, flags, json }) => {
    const revoke = getOptionalStringFlag(flags, 'revoke')
    if (revoke) {
      // Orca Cloud compatibility: older sandbox images run `pair --revoke <id> --json` and check
      // `.result.revoked`. Same revoke as `pair revoke`; an unknown ID answers revoked: false.
      const response = await revokePairedDevice(client, revoke)
      if (response.result.status === 'cleanup_failed') {
        throw new RuntimeClientError(
          'device_revoke_failed',
          'Could not finish revoking access. Retry the command.'
        )
      }
      const revoked = response.result.status === 'revoked'
      printResult({ ...response, result: { ...response.result, revoked } }, json, () =>
        revoked
          ? `Revoked access for ${escapeTerminalControlCharacters(revoke, true)}.`
          : `No device or access link ${escapeTerminalControlCharacters(revoke, true)}.`
      )
      return
    }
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
    const params: PairingCreateOfferParams = {
      scope: mobile ? 'mobile' : 'runtime',
      address: getOptionalStringFlag(flags, 'address'),
      relay: flags.get('relay') === true,
      grantDesktopControl: flags.get('grant-desktop-control') === true,
      rotate: flags.get('rotate') === true,
      ...(await callerTerminal(client))
    }
    const response = await client.call<PairingCreateOfferResult>(
      PAIRING_CREATE_OFFER_METHOD,
      params
    )
    printResult(response, json, formatPairingOffer)
    if (!response.result.available) {
      process.exitCode = 1
    }
  },
  'pair mobile': async ({ client, flags, json }) => {
    if (client.isRemote) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Run `orca pair mobile [target-host]` against your local Orca desktop (without --environment or --host) so the QR opens on screen.'
      )
    }
    const targetHost = getOptionalStringFlag(flags, 'target-host')?.trim() || undefined
    const response = await client.call<{ opened: boolean; host: string }>(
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
    const response = await client.call<PairingListDevicesResult>(PAIRING_LIST_DEVICES_METHOD)
    printResult(response, json, formatPairingDevices)
  },
  'pair revoke': async ({ client, flags, json }) => {
    const deviceId = getOptionalStringFlag(flags, 'device-id')
    if (!deviceId) {
      throw new RuntimeClientError('invalid_argument', 'Usage: orca pair revoke <id>')
    }
    const response = await revokePairedDevice(client, deviceId)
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
  },
  sender: async ({ client, json }) => {
    const response = await client.call<TurnSenderResult>(TURN_SENDER_METHOD, undefined)
    printResult(response, json, (result) =>
      result.sender
        ? `Last message from device ${result.sender.deviceId}.`
        : 'No paired device has messaged this agent.'
    )
  }
}
