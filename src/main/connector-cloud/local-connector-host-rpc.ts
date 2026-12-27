// Shared RPC host resolution and setup-recovery runners for local connector hosts (Lark, Telegram).
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '#shared/connectors/local-connector-host-contract'
import {
  classifyLocalConnectorHostError,
  type LocalConnectorHostHandle,
  type LocalConnectorHostResult
} from './local-connector-host-lifecycle'

type RpcResult<T> = { ok: true; value: T } | { ok: false; error: string }

export type LocalConnectorConnectHost<TService, TCred> =
  | TService
  | ((cred: TCred) => Promise<TService>)

export type LocalConnectorSetupRecovery<TService, TCred> = {
  domainOverride?: string
  overwriteAndStart: (cred: TCred) => Promise<TService>
}

export function createLocalConnectorRpc<TContext, TService, TCred>(config: {
  offError: string
  isEnabled?: () => boolean
  getHost: (ctx: TContext) => TService | null
  getLifecycle: (ctx: TContext) => LocalConnectorHostHandle<TService> | null | undefined
  /** Overwriting unreadable credentials drops every agent's, so a teammate may not. */
  mayOverwriteCredentials: (ctx: TContext) => boolean
  overwriteCredentials: (filePath: string, cred: TCred) => Promise<unknown>
}) {
  const ensure = async (
    ctx: TContext,
    ifConfigured?: boolean
  ): Promise<LocalConnectorHostResult<TService>> => {
    if (config.isEnabled && !config.isEnabled()) {
      return { status: 'off' }
    }
    const active = config.getHost(ctx)
    if (active) {
      return { status: 'ready', host: active }
    }
    const lifecycle = config.getLifecycle(ctx)
    return lifecycle
      ? lifecycle.ensureStarted(ifConfigured ? { ifConfigured: true } : undefined)
      : { status: 'off' }
  }

  const toError = (
    res: Exclude<LocalConnectorHostResult<TService>, { status: 'ready' }>
  ): RpcResult<never> => ({
    ok: false,
    error: res.status === 'failed' ? res.reason : config.offError
  })

  return {
    readState: async <T>(
      ctx: TContext,
      readLive: (host: TService) => Promise<T> | T,
      empty: T
    ): Promise<RpcResult<T>> => {
      const res = await ensure(ctx, true)
      if (res.status === 'idle') {
        return { ok: true, value: empty }
      }
      if (res.status !== 'ready') {
        return toError(res)
      }
      try {
        return { ok: true, value: await readLive(res.host) }
      } catch (error) {
        return { ok: false, error: classifyLocalConnectorHostError(error) }
      }
    },

    withHost: async <T>(
      ctx: TContext,
      run: (host: TService) => Promise<RpcResult<T>>
    ): Promise<RpcResult<T>> => {
      const res = await ensure(ctx)
      return res.status === 'ready' ? run(res.host) : toError(res)
    },

    withSetupHost: async <T>(
      ctx: TContext,
      run: (
        host: TService | null,
        recovery?: LocalConnectorSetupRecovery<TService, TCred>
      ) => Promise<RpcResult<T>>
    ): Promise<RpcResult<T>> => {
      const res = await ensure(ctx)
      if (res.status === 'ready') {
        return run(res.host)
      }
      if (
        res.status !== 'failed' ||
        res.reason !== LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE ||
        !config.mayOverwriteCredentials(ctx)
      ) {
        return toError(res)
      }
      const lifecycle = config.getLifecycle(ctx)
      if (!lifecycle) {
        return { ok: false, error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE }
      }
      try {
        return await run(null, {
          ...(lifecycle.endpointOverride ? { domainOverride: lifecycle.endpointOverride } : {}),
          overwriteAndStart: async (cred) => {
            const started = await lifecycle.recoverWith(() =>
              config.overwriteCredentials(lifecycle.credentialFilePath(), cred)
            )
            if (started.status !== 'ready') {
              throw new Error(started.status === 'failed' ? started.reason : config.offError)
            }
            return started.host
          }
        })
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'connect_failed' }
      }
    }
  }
}
