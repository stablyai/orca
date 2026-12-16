import { readCodexStateDbBackfillOffMain } from '../../codex/history/index/codex-state-db-off-main'
import { resolveCodexHostProxyPlan } from '../../rate-limits/providers/codex/codex-rpc-proxy-env'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { CodexSystemDefaultIdentity } from '../../../shared/agent-accounts/managed-account-types'
import { classifyCodexAccountRead } from '../../codex/structured/catalog/codex-models-cache-freshness'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../codex-cli/codex-home-process-lock'
import { runCodexAppServerProbe } from '../../rate-limits/providers/codex/codex-app-server-spawn'
import { runCodexAppServerRequest } from '../../rate-limits/providers/codex/codex-rpc-rate-limit-probe'
import { systemDefaultUsesKeyring } from '../../rate-limits/providers/codex/codex-usage-routing'

type AuthKind = CodexSystemDefaultIdentity['authKind'] | undefined
const ACCOUNT_TIMEOUT_MS = 5000
const pending = new Map<string, Promise<AuthKind>>()

export async function readKeyringAuthKind(
  home: string,
  networkProxySettings?: NetworkProxySettings
): Promise<AuthKind> {
  const usesKeyring = await systemDefaultUsesKeyring(home)
  if (!usesKeyring) {
    return usesKeyring === undefined ? undefined : 'none'
  }
  const key = resolveCodexHomeProcessLockKey(home)
  const existing = pending.get(key)
  if (existing) {
    return existing
  }
  const signal = AbortSignal.timeout(ACCOUNT_TIMEOUT_MS)
  const probe = probeAccount(home, key, networkProxySettings, signal)
  const result = waitForPromiseWithSignal(probe, signal).catch(() => undefined)
  pending.set(key, result)
  try {
    return await result
  } finally {
    pending.delete(key)
  }
}

async function probeAccount(
  home: string,
  key: string,
  networkProxySettings: NetworkProxySettings | undefined,
  signal: AbortSignal
): Promise<AuthKind> {
  const plan = await resolveCodexHostProxyPlan(
    { ...process.env, CODEX_HOME: home },
    networkProxySettings,
    signal
  )
  const route = plan.attempts[0]
  if (!route || signal.aborted) {
    return undefined
  }
  return withCodexHomeProcessLock(key, async (): Promise<AuthKind> => {
    signal.throwIfAborted()
    // A short-lived app-server must not claim the session index rebuild.
    if (
      (
        await waitForPromiseWithSignal(
          readCodexStateDbBackfillOffMain(home, { fresh: true }),
          signal
        )
      ).pending === 'pending'
    ) {
      return undefined
    }
    signal.throwIfAborted()
    const reply = await runCodexAppServerProbe(
      { codexHomePath: home, envOverride: route.env, signal, rpcTimeoutMs: ACCOUNT_TIMEOUT_MS },
      (ctx) =>
        runCodexAppServerRequest({
          ...ctx,
          signal,
          method: 'account/read',
          params: { refreshToken: false }
        })
    )
    const kind = reply.kind === 'ok' ? classifyCodexAccountRead(reply.result) : 'unknown'
    switch (kind) {
      case 'chatgpt':
        return 'oauth'
      case 'custom':
      case 'apiKey':
        return 'api-key'
      case 'notSignedIn':
        return 'none'
      case 'rpcError':
      case 'unknown':
        return undefined
    }
  })
}
