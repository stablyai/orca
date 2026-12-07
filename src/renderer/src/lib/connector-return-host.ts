import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { ConnectorConnectSource } from '../../../shared/connectors/connector-cloud-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'

export const CONNECTOR_TRIP_MS = 10 * 60_000

export type PairedConnectorReturn = {
  hostId: `runtime:${string}`
  pairingRevision: number
  expiresAt: number
}

const returnHosts = new Map<ConnectorConnectSource, ExecutionHostId | PairedConnectorReturn>()
const storageKey = (source: ConnectorConnectSource): string =>
  `orca.bots.connectorReturn.v1.${source}`

function readStoredReturn(
  source: ConnectorConnectSource
): PairedConnectorReturn | null | undefined {
  try {
    const raw = localStorage.getItem(storageKey(source))
    if (raw === null) {
      return undefined
    }
    const record: unknown = JSON.parse(raw)
    if (
      typeof record === 'object' &&
      record !== null &&
      'hostId' in record &&
      typeof record.hostId === 'string' &&
      'pairingRevision' in record &&
      typeof record.pairingRevision === 'number' &&
      Number.isSafeInteger(record.pairingRevision) &&
      'expiresAt' in record &&
      typeof record.expiresAt === 'number' &&
      Number.isSafeInteger(record.expiresAt)
    ) {
      const host = parseRoutableExecutionHostId(record.hostId)
      if (host?.kind === 'runtime' && host.id === record.hostId) {
        return {
          hostId: host.id,
          pairingRevision: record.pairingRevision,
          expiresAt: record.expiresAt
        }
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      return undefined
    }
  }
  removeStoredReturn(source)
  return null
}

function removeStoredReturn(
  source: ConnectorConnectSource,
  expected?: PairedConnectorReturn
): void {
  try {
    const key = storageKey(source)
    if (!expected || localStorage.getItem(key) === JSON.stringify(expected)) {
      localStorage.removeItem(key)
    }
  } catch {
    // A profile with unavailable storage still keeps the trip in memory.
  }
}

/** The most recently opened trip per source. Only client returns need to survive a reload. */
export function rememberConnectorReturnHost(
  source: ConnectorConnectSource,
  host: ExecutionHostId | PairedConnectorReturn
): void {
  if (typeof host === 'string') {
    removeStoredReturn(source)
    returnHosts.set(source, host)
    return
  }
  returnHosts.delete(source)
  try {
    localStorage.setItem(storageKey(source), JSON.stringify(host))
  } catch {
    returnHosts.set(source, host)
  }
}

export function forgetPairedConnectorReturn(
  source: ConnectorConnectSource,
  record: PairedConnectorReturn
): void {
  if (returnHosts.get(source) === record) {
    returnHosts.delete(source)
  }
  removeStoredReturn(source, record)
}

export function cancelPairedConnectorReturn(
  source: ConnectorConnectSource,
  hostId: ExecutionHostId
): number | undefined {
  const record = readStoredReturn(source) ?? returnHosts.get(source)
  if (record && typeof record !== 'string' && record.hostId === hostId) {
    forgetPairedConnectorReturn(source, record)
    return record.pairingRevision
  }
  return undefined
}

/** Null is an expired or replaced saved return. A missing route keeps the local fallback. */
export function connectorReturnHost(
  source: ConnectorConnectSource
): ExecutionHostId | PairedConnectorReturn | null {
  const stored = readStoredReturn(source)
  if (stored === null) {
    return null
  }
  const record = stored ?? returnHosts.get(source) ?? LOCAL_EXECUTION_HOST_ID
  if (typeof record === 'string') {
    return record
  }
  const host = parseRoutableExecutionHostId(record.hostId)
  const revision =
    host?.kind === 'runtime' ? getRuntimeEnvironmentRevision(host.environmentId) : undefined
  // At launch the renderer catalog may still be loading. The RPC also carries the saved revision.
  if (
    record.expiresAt <= Date.now() ||
    (revision !== undefined && revision !== record.pairingRevision)
  ) {
    forgetPairedConnectorReturn(source, record)
    return null
  }
  return record
}
