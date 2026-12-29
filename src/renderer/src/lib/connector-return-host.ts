import { CONNECT_UPDATE_HOST } from '@/lib/host-copy/bot-host-copy'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { sharedBotHostsAnswered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { refreshRuntimeEnvironmentCatalogWithResult } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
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

type ReturnHost = ExecutionHostId | PairedConnectorReturn | null
const returnHosts = new Map<ConnectorConnectSource, ReturnHost>()
const returnLoopbacks = new Map<
  ConnectorConnectSource,
  { record: PairedConnectorReturn; cancel: () => void }
>()
const storageKey = (source: ConnectorConnectSource): string =>
  `orca.bots.connectorReturn.v1.${source}`

const samePairedReturn = (a: PairedConnectorReturn, b: PairedConnectorReturn): boolean =>
  a.hostId === b.hostId && a.pairingRevision === b.pairingRevision && a.expiresAt === b.expiresAt

function cancelReturnLoopback(
  source: ConnectorConnectSource,
  expected?: PairedConnectorReturn
): void {
  const entry = returnLoopbacks.get(source)
  if (entry && (!expected || samePairedReturn(entry.record, expected))) {
    returnLoopbacks.delete(source)
    entry.cancel()
  }
}

function rememberEndedReturn(source: ConnectorConnectSource): void {
  returnHosts.set(source, null)
  try {
    sessionStorage.setItem(storageKey(source), 'ended')
  } catch {
    // The in-memory marker still covers this renderer.
  }
}

function hasEndedReturn(source: ConnectorConnectSource): boolean {
  try {
    return sessionStorage.getItem(storageKey(source)) === 'ended'
  } catch {
    return false
  }
}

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
  if (removeStoredReturn(source)) {
    rememberEndedReturn(source)
  }
  return null
}

function removeStoredReturn(
  source: ConnectorConnectSource,
  expected?: PairedConnectorReturn
): boolean {
  try {
    const key = storageKey(source)
    if (!expected || localStorage.getItem(key) === JSON.stringify(expected)) {
      localStorage.removeItem(key)
      return true
    }
  } catch {
    // A profile with unavailable storage still keeps the trip in memory.
  }
  return false
}

/** The most recently opened trip per source. Only client returns need to survive a reload. */
export function rememberConnectorReturnHost(
  source: ConnectorConnectSource,
  host: ExecutionHostId | PairedConnectorReturn,
  cancelLoopback?: () => void
): void {
  cancelReturnLoopback(source)
  try {
    sessionStorage.removeItem(storageKey(source))
  } catch {
    // The active route takes precedence where session storage is unavailable.
  }
  if (typeof host === 'string') {
    removeStoredReturn(source)
    returnHosts.set(source, host)
    return
  }
  if (cancelLoopback) {
    returnLoopbacks.set(source, { record: host, cancel: cancelLoopback })
  }
  returnHosts.delete(source)
  try {
    localStorage.setItem(storageKey(source), JSON.stringify(host))
  } catch {
    removeStoredReturn(source)
    returnHosts.set(source, host)
  }
}

export function forgetPairedConnectorReturn(
  source: ConnectorConnectSource,
  record: PairedConnectorReturn | undefined
): void {
  if (!record) {
    return
  }
  cancelReturnLoopback(source, record)
  const removed = removeStoredReturn(source, record)
  if (removed || returnHosts.get(source) === record) {
    // A reload must still distinguish an ended return from the legacy local fallback.
    rememberEndedReturn(source)
  }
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

/** A known ended return is null. Only an unknown route keeps the legacy local fallback. */
export function connectorReturnHost(source: ConnectorConnectSource): ReturnHost {
  const record = readStoredReturn(source)
  const host = record === undefined ? returnHosts.get(source) : record
  return host === undefined ? (hasEndedReturn(source) ? null : LOCAL_EXECUTION_HOST_ID) : host
}

export function hasConnectorReturnHost(
  source: ConnectorConnectSource,
  route: Exclude<ReturnHost, null>
): boolean {
  const current = connectorReturnHost(source)
  return typeof route === 'string'
    ? current === route
    : current !== null && typeof current !== 'string' && samePairedReturn(current, route)
}

/** Verifies a paired host can run a client-returned sign-in and pins its pairing revision. */
export async function resolvePairedConnectorReturn(
  hostId: ExecutionHostId,
  hasBot: boolean,
  failedError: string
): Promise<
  | { ok: true; value: PairedConnectorReturn | undefined }
  | { ok: false; error: string; olderHost: boolean }
> {
  try {
    const host = parseRoutableExecutionHostId(hostId)
    if (host?.kind !== 'runtime') {
      throw new Error(failedError)
    }
    const pairingRevision = getRuntimeEnvironmentRevision(host.environmentId)
    await assertRuntimeEnvironmentCapability(
      host.environmentId,
      CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY,
      CONNECT_UPDATE_HOST
    )
    if (
      pairingRevision === undefined ||
      pairingRevision !== getRuntimeEnvironmentRevision(host.environmentId)
    ) {
      throw new Error(failedError)
    }
    return {
      ok: true,
      value: { hostId: host.id, pairingRevision, expiresAt: Date.now() + CONNECTOR_TRIP_MS }
    }
  } catch (error) {
    const olderHost = error instanceof Error && error.message === CONNECT_UPDATE_HOST
    return olderHost && !hasBot
      ? { ok: true, value: undefined }
      : { ok: false, error: olderHost ? CONNECT_UPDATE_HOST : failedError, olderHost }
  }
}

export async function isCurrentPairedConnectorReturn(
  source: ConnectorConnectSource,
  record: PairedConnectorReturn
): Promise<boolean> {
  const host = parseRoutableExecutionHostId(record.hostId)
  if (host?.kind !== 'runtime' || record.expiresAt <= Date.now()) {
    forgetPairedConnectorReturn(source, record)
    return false
  }
  if (getRuntimeEnvironmentRevision(host.environmentId) === undefined) {
    await sharedBotHostsAnswered()
  }
  const revision = getRuntimeEnvironmentRevision(host.environmentId)
  // A cold renderer may not have loaded the catalog yet. Distinguish that from removal.
  const catalog = revision === undefined ? await refreshRuntimeEnvironmentCatalogWithResult() : null
  if (
    record.expiresAt <= Date.now() ||
    (catalog !== null
      ? catalog.get(host.environmentId)?.revision !== record.pairingRevision
      : revision !== undefined && revision !== record.pairingRevision)
  ) {
    forgetPairedConnectorReturn(source, record)
    return false
  }
  return hasConnectorReturnHost(source, record)
}
