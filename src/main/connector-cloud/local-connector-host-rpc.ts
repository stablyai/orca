// Shared RPC host-resolution and credential-recovery runners for local connectors (Lark, Telegram).
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '../../shared/connectors/local-connector-host-contract'
import type {
  LocalConnectorHostHandle,
  LocalConnectorRpcResult
} from './local-connector-host-lifecycle'

export type LocalConnectorHostAccessor<TService> = {
  offError: string
  isEnabled?: () => boolean
  getHost: () => TService | null
  lifecycle: LocalConnectorHostHandle<TService> | null | undefined
}

export async function resolveLocalConnectorHost<TService>(
  accessor: LocalConnectorHostAccessor<TService>,
  options?: { ifConfigured?: boolean; allowUnreadable?: boolean }
): Promise<
  | { ok: true; status: 'ready'; host: TService }
  | { ok: true; status: 'idle' }
  | { ok: true; status: 'unreadable' }
  | { ok: false; error: string }
> {
  if (accessor.isEnabled && !accessor.isEnabled()) {
    return { ok: false, error: accessor.offError }
  }
  const active = accessor.getHost()
  if (active) {
    return { ok: true, status: 'ready', host: active }
  }
  if (!accessor.lifecycle) {
    return { ok: false, error: accessor.offError }
  }
  const ensured = await accessor.lifecycle.ensureStarted(
    options?.ifConfigured ? { ifConfigured: true } : undefined
  )
  if (ensured.status === 'ready') {
    return { ok: true, status: 'ready', host: ensured.host }
  }
  if (ensured.status === 'idle') {
    return options?.ifConfigured
      ? { ok: true, status: 'idle' }
      : { ok: false, error: accessor.offError }
  }
  if (ensured.status === 'off') {
    return { ok: false, error: accessor.offError }
  }
  return options?.allowUnreadable && ensured.reason === LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
    ? { ok: true, status: 'unreadable' }
    : { ok: false, error: ensured.reason }
}

export async function runLocalHostMethod<TService, T>(
  accessor: LocalConnectorHostAccessor<TService>,
  run: (host: TService) => Promise<LocalConnectorRpcResult<T>>
): Promise<LocalConnectorRpcResult<T>> {
  const resolved = await resolveLocalConnectorHost(accessor)
  return !resolved.ok
    ? resolved
    : resolved.status === 'ready'
      ? run(resolved.host)
      : { ok: false, error: accessor.offError }
}

export async function runLocalSetupMethod<TService, T>(
  accessor: LocalConnectorHostAccessor<TService>,
  run: () => Promise<LocalConnectorRpcResult<T>>
): Promise<LocalConnectorRpcResult<T>> {
  const resolved = await resolveLocalConnectorHost(accessor, { allowUnreadable: true })
  return resolved.ok ? run() : resolved
}

export async function runWithRecoverableLocalHost<TService, T>(
  accessor: LocalConnectorHostAccessor<TService>,
  run: (
    host: TService,
    recovering: boolean
  ) => Promise<{ recovered: boolean; result: LocalConnectorRpcResult<T> }>,
  finalizeRecovered: (
    host: TService,
    result: LocalConnectorRpcResult<T>
  ) => Promise<LocalConnectorRpcResult<T>>
): Promise<LocalConnectorRpcResult<T>> {
  const resolved = await resolveLocalConnectorHost(accessor, { allowUnreadable: true })
  if (!resolved.ok) {
    return resolved
  }
  if (resolved.status === 'ready') {
    return (await run(resolved.host, false)).result
  }
  if (!accessor.lifecycle) {
    return { ok: false, error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE }
  }
  const recovery = await accessor.lifecycle.recover(async (candidate) => {
    const out = await run(candidate, true)
    return { recovered: out.recovered, value: out.result }
  })
  if (recovery.status === 'off') {
    return { ok: false, error: accessor.offError }
  }
  if (recovery.status === 'failed') {
    return { ok: false, error: recovery.reason }
  }
  return recovery.status === 'unchanged'
    ? recovery.value
    : finalizeRecovered(recovery.host, recovery.value)
}
