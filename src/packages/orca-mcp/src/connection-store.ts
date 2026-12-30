import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { decodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import {
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { exchangeRemotePairingTicket } from '#shared/remote-runtime/pairing/remote-pairing-ticket-exchange'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { OUTBOUND_WEBHOOKS_RUNTIME_CAPABILITY } from '#shared/outbound-webhooks/outbound-webhook-types'

export type SavedOrcaMcpConnection = {
  schemaVersion: 1
  endpoint: string
  hostPublicKeyB64: string
  deviceToken: string
  pairedDeviceId?: string
  hostName?: string
  savedAt: number
}

export function defaultConnectionConfigPath(): string {
  const override = process.env.ORCA_MCP_CONFIG?.trim()
  if (override) {
    return override
  }
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, 'orca-mcp', 'connection.json')
}

function isSavedConnection(value: unknown): value is SavedOrcaMcpConnection {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  return (
    'schemaVersion' in value &&
    value.schemaVersion === 1 &&
    'endpoint' in value &&
    typeof value.endpoint === 'string' &&
    'hostPublicKeyB64' in value &&
    typeof value.hostPublicKeyB64 === 'string' &&
    'deviceToken' in value &&
    typeof value.deviceToken === 'string'
  )
}

export function loadSavedConnection(
  configPath = defaultConnectionConfigPath()
): SavedOrcaMcpConnection | null {
  if (!existsSync(configPath)) {
    return null
  }
  const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf-8'))
  if (!isSavedConnection(parsed)) {
    throw new Error(`Invalid orca-mcp connection file at ${configPath}`)
  }
  return parsed
}

export function saveConnection(
  connection: SavedOrcaMcpConnection,
  configPath = defaultConnectionConfigPath()
): void {
  const dir = dirname(configPath)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  const tmpPath = `${configPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(tmpPath, JSON.stringify(connection, null, 2), { encoding: 'utf-8', mode: 0o600 })
    if (process.platform !== 'win32') {
      chmodSync(tmpPath, 0o600)
    }
    renameSync(tmpPath, configPath)
  } catch (error) {
    rmSync(tmpPath, { force: true })
    throw error
  }
}

export function toPairedRuntimeConnection(
  saved: Pick<
    SavedOrcaMcpConnection,
    'endpoint' | 'hostPublicKeyB64' | 'deviceToken' | 'pairedDeviceId'
  >
): PairedRuntimeConnection {
  return {
    endpoint: saved.endpoint,
    hostPublicKeyB64: saved.hostPublicKeyB64,
    credential: { kind: 'token', deviceToken: saved.deviceToken },
    ...(saved.pairedDeviceId ? { pairedDeviceId: saved.pairedDeviceId } : {})
  }
}

export async function pairAndSaveConnection(
  pairingCode: string,
  configPath = defaultConnectionConfigPath()
): Promise<{
  saved: SavedOrcaMcpConnection
  exchanged: boolean
  supportsOutboundWebhooks: boolean
  hostVersion: string | null
}> {
  const offer = decodePairingOffer(pairingCode.trim())
  if (offer.scope === 'mobile') {
    throw new Error(
      'Mobile pairing links are not supported by orca-mcp. Run `orca pair --address <host> --grant-webhooks` on the Orca host to generate a runtime access link.'
    )
  }
  const initialConnection = pairedRuntimeConnectionFromOffer(offer)
  const statusResponse = await sendRemoteRuntimeRequestOnSocket<RuntimeStatus>(
    initialConnection,
    'status.get',
    undefined,
    15_000
  )
  if (!statusResponse.ok) {
    throw new Error(`Failed to verify Orca host during pairing: ${statusResponse.error.message}`)
  }
  const status = statusResponse.result
  const initialSaved: SavedOrcaMcpConnection = {
    schemaVersion: 1,
    endpoint: offer.endpoint,
    hostPublicKeyB64: offer.publicKeyB64,
    deviceToken: offer.deviceToken,
    ...(offer.pairedDeviceId ? { pairedDeviceId: offer.pairedDeviceId } : {}),
    ...(status.runtimeId ? { hostName: status.runtimeId } : {}),
    savedAt: Date.now()
  }
  // Save before exchanging so a failed save never strands a consumed one-time pairing ticket.
  saveConnection(initialSaved, configPath)

  const exchangedSaved = await exchangeRemotePairingTicket({
    offer,
    hostCapabilities: status.capabilities,
    saveExchanged: async (deviceToken) => {
      const next: SavedOrcaMcpConnection = {
        ...initialSaved,
        deviceToken,
        savedAt: Date.now()
      }
      saveConnection(next, configPath)
      return next
    }
  })

  return {
    saved: exchangedSaved ?? initialSaved,
    exchanged: exchangedSaved !== null,
    supportsOutboundWebhooks:
      status.capabilities?.includes(OUTBOUND_WEBHOOKS_RUNTIME_CAPABILITY) === true,
    hostVersion: status.appVersion ?? null
  }
}
