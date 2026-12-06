import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { invalidateWslAntigravityOwnerUsage } from '@/runtime/provider-accounts/observations/wsl-antigravity-owner-usage-store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type {
  AntigravityAccountSetProxyResult,
  AntigravityAccountState,
  AntigravityAccountSummary,
  AntigravityAccountTarget
} from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { ANTIGRAVITY_ACCOUNT_PROXY_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export async function setAntigravityAccountProxy(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountId: string,
  proxyUrl: string | null,
  proxyBypassRules?: string | null
): Promise<AntigravityAccountSetProxyResult> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_ACCOUNT_PROXY_RUNTIME_CAPABILITY,
      'Update Orca on this host to configure per-account proxies for Antigravity.'
    )
  }
  const result = await callRuntimeRpc<AntigravityAccountSetProxyResult>(
    owner,
    'accounts.antigravitySetProxy',
    {
      target,
      accountId,
      proxyUrl,
      ...(proxyBypassRules !== undefined ? { proxyBypassRules } : {})
    },
    { timeoutMs: 20_000 }
  )
  if (owner.kind === 'local' && target.runtime === 'wsl') {
    invalidateWslAntigravityOwnerUsage(target.wslDistro ?? result.resolvedWslDistro ?? null)
  }
  return result
}

export async function runAntigravityAccountProxySave({
  owner,
  target,
  accountId,
  proxyUrl,
  proxyBypassRules,
  mounted,
  setState,
  setSavingProxy
}: {
  owner: RuntimeClientTarget
  target: AntigravityAccountTarget
  accountId: string
  proxyUrl: string | null
  proxyBypassRules: string | null
  mounted: MutableRefObject<boolean>
  setState: Dispatch<SetStateAction<AntigravityAccountState | null>>
  setSavingProxy: Dispatch<SetStateAction<boolean>>
}): Promise<void> {
  setSavingProxy(true)
  try {
    const updated = await setAntigravityAccountProxy(
      owner,
      target,
      accountId,
      proxyUrl,
      proxyBypassRules
    )
    if (!mounted.current) {
      return
    }
    setState((prev) =>
      prev
        ? {
            ...prev,
            accounts: prev.accounts.map((entry): AntigravityAccountSummary => {
              if (entry.id !== updated.accountId) {
                return entry
              }
              const {
                proxyDisplay: _pd,
                proxyHasCredentials: _pc,
                proxyBypassRules: _pb,
                proxyInvalid: _pi,
                ...rest
              } = entry
              return {
                ...rest,
                ...(updated.proxyDisplay ? { proxyDisplay: updated.proxyDisplay } : {}),
                ...(updated.proxyHasCredentials ? { proxyHasCredentials: true as const } : {}),
                ...(updated.proxyBypassRules ? { proxyBypassRules: updated.proxyBypassRules } : {})
              }
            })
          }
        : prev
    )
  } finally {
    if (mounted.current) {
      setSavingProxy(false)
    }
  }
}
