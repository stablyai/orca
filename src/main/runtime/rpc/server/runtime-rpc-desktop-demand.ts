import { join } from 'node:path'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { botShareUsable } from '../../../../shared/bots/bot-team-shares'
import type { OrcaRuntimeRpcServerOptions } from './runtime-rpc-pairing-types'
import {
  BOT_SHARE_DEVICES_FILENAME,
  DEVICE_REGISTRY_FILENAME,
  PHONE_CREDENTIAL_OUTBOX_FILENAME,
  PUSH_UNREGISTER_OUTBOX_FILENAME,
  RELAY_REVOKE_OUTBOX_FILENAME,
  RELAYED_PHONE_SERVERS_FILENAME
} from './pairing/mobile-pairing-files'

// Only a missing file or a positively identified empty store can skip the full recovery path.
async function needsRecovery(directory: string, name: string): Promise<boolean> {
  try {
    const { buffer } = await readNodeFileWithinLimit(join(directory, name), 512, {
      regularFileOnly: true
    })
    const value: unknown = JSON.parse(buffer.toString('utf8'))
    if (name === BOT_SHARE_DEVICES_FILENAME) {
      return !(
        value &&
        typeof value === 'object' &&
        'v' in value &&
        value.v === 1 &&
        'devices' in value &&
        Array.isArray(value.devices) &&
        value.devices.length === 0
      )
    }
    return !Array.isArray(value) || value.length !== 0
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
  }
}

export function hasBotShares({ runtime }: OrcaRuntimeRpcServerOptions): boolean {
  return runtime.bots
    .list()
    .some((bot) => bot.shares?.some((share) => share.kind === 'invite' || botShareUsable(share)))
}

export function hasExplicitListener(options: OrcaRuntimeRpcServerOptions): boolean {
  return Boolean(
    options.exposeNetworkByDefault ||
    options.pinnedBindHost ||
    options.serveNetworkSources ||
    options.requirePinnedWsPort ||
    options.preferPinnedWsPort
  )
}

export async function needsDesktopPairing(options: OrcaRuntimeRpcServerOptions): Promise<boolean> {
  if (hasExplicitListener(options) || hasBotShares(options)) {
    return true
  }
  // A last device can leave durable cleanup for Relay, push or a paired server.
  const stores = [
    DEVICE_REGISTRY_FILENAME,
    BOT_SHARE_DEVICES_FILENAME,
    RELAY_REVOKE_OUTBOX_FILENAME,
    PUSH_UNREGISTER_OUTBOX_FILENAME,
    PHONE_CREDENTIAL_OUTBOX_FILENAME,
    RELAYED_PHONE_SERVERS_FILENAME
  ]
  const demand = await Promise.all(stores.map((name) => needsRecovery(options.userDataPath, name)))
  return demand.some(Boolean)
}
