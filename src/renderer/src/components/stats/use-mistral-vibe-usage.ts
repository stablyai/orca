import { useCallback, useEffect, useRef, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export type MistralVibeUsage = {
  reading: ProviderRateLimits | null
  configured: boolean
  known: boolean
  pending: boolean
  error: string | null
  refresh: () => Promise<void>
  openAccounts: () => void
}

async function refreshMistralVibeUsage(
  host: RuntimeClientTarget,
  handlers: {
    isCurrent: () => boolean
    onReading: (limits: RateLimitState | null) => void
    onError: () => void
    onSettled: () => void
  }
): Promise<void> {
  try {
    const snapshot = await callRuntimeRpc<ProviderAccountsSnapshot>(
      host,
      'accounts.list',
      { refreshUsage: true, refreshProvider: 'mistral-vibe' },
      { timeoutMs: 35_000 }
    )
    if (handlers.isCurrent()) {
      handlers.onReading(snapshot.rateLimits)
    }
  } catch {
    if (handlers.isCurrent()) {
      handlers.onError()
    }
  } finally {
    if (handlers.isCurrent()) {
      handlers.onSettled()
    }
  }
}

export function useMistralVibeUsage(): MistralVibeUsage {
  const t = useTranslate()
  const host = useAppStoreKey('statsHost')
  const localReading = useAppStoreKey('rateLimits', (limits) => limits.mistralVibe)
  const localConfigured = useAppStoreKey('rateLimits', (limits) => limits.mistralVibeAuthConfigured)
  const [remote, setRemote] = useState<RateLimitState | null>(null)
  const [pending, setPending] = useState(false)
  const [known, setKnown] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++generation.current
    setPending(true)
    setError(null)
    return refreshMistralVibeUsage(host, {
      isCurrent: () => request === generation.current,
      onReading: (rateLimits) => {
        setKnown(rateLimits?.mistralVibeAuthConfigured !== undefined)
        if (host.kind === 'local' && rateLimits) {
          appStoreActions.setRateLimitsFromPush(rateLimits)
        } else {
          setRemote(rateLimits)
        }
      },
      onError: () => {
        setRemote(null)
        setKnown(false)
        setError(
          t(
            'auto.components.stats.MistralVibeUsagePane.error',
            'Could not read Mistral Vibe usage from this host. Check the connection and host version, then retry.'
          )
        )
      },
      onSettled: () => setPending(false)
    })
  }, [host, t])
  useEffect(() => {
    setKnown(false)
    setRemote(null)
    void refresh()
    return () => {
      generation.current += 1
    }
  }, [refresh])
  return {
    reading: (host.kind === 'local' ? localReading : remote?.mistralVibe) ?? null,
    configured:
      (host.kind === 'local' ? localConfigured : remote?.mistralVibeAuthConfigured) === true,
    known,
    pending,
    error,
    refresh,
    openAccounts: () => {
      appStoreActions.openSettingsTarget({
        pane: 'accounts',
        repoId: null,
        sectionId: 'accounts-mistral-vibe',
        hostScope: host
      })
      appStoreActions.openSettingsPage()
    }
  }
}
