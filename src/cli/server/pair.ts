import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRepoList } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { PAIRING_OFFER_CREATOR_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/pairing/pairing-offer-creator-capability'
import {
  PAIRING_CREATE_OFFER_METHOD,
  type PairingCreateOfferParams,
  type PairingCreateOfferResult
} from '../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import {
  PAIRING_LIST_DEVICES_METHOD,
  PAIRING_REVOKE_DEVICE_METHOD,
  type PairingListDevicesResult,
  type PairingRevokeDeviceResult
} from '../../shared/remote-runtime/pairing/pairing-device-admin-contract'
import { getRepoExecutionHostId } from '../../shared/execution-host/execution-host'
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

/** A mistyped id, or a project on SSH or another host, would mint a link that reaches nothing; name it instead. */
async function requireShareableProjects(client: RuntimeClient, projects: string[]): Promise<void> {
  const { repos } = (await client.call<RuntimeRepoList>('repo.list')).result
  const shareable = new Set(
    repos.filter((repo) => getRepoExecutionHostId(repo) === 'local').map((repo) => repo.id)
  )
  const rejected = projects.filter((id) => !shareable.has(id))
  if (projects.length === 0 || rejected.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--projects needs ids of projects on this computer from \`orca repo list --json\`${rejected.length > 0 ? `; unknown or on another host: ${rejected.join(', ')}` : ''}`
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
    // An empty value (an unset shell variable) must fail, never fall back to a full-access link.
    const projects = getOptionalStringFlagAllowingEmpty(flags, 'projects')
      ?.split(',')
      .map((id) => id.trim())
      .filter(Boolean)
    if (projects !== undefined && (mobile || flags.get('grant-desktop-control') === true)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--projects applies only to an access link without --grant-desktop-control'
      )
    }
    if (projects !== undefined) {
      await requireShareableProjects(client, projects)
    }
    const params: PairingCreateOfferParams = {
      scope: mobile ? 'mobile' : 'runtime',
      ...(projects ? { projects } : {}),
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
    requirePairingOwner(client)
    const response = await client.call<PairingRevokeDeviceResult>(PAIRING_REVOKE_DEVICE_METHOD, {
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
