import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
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

export function useMistralVibeUsage(): MistralVibeUsage {
  const t = useTranslate()
  const host = useAppStore((s) => s.statsHost)
  const localReading = useAppStore((s) => s.rateLimits.mistralVibe)
  const localConfigured = useAppStore((s) => s.rateLimits.mistralVibeAuthConfigured)
  const [remote, setRemote] = useState<RateLimitState | null>(null)
  const [pending, setPending] = useState(false)
  const [known, setKnown] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++generation.current
    setPending(true)
    setError(null)
    try {
      const snapshot = await callRuntimeRpc<ProviderAccountsSnapshot>(
        host,
        'accounts.list',
        {
          refreshUsage: true,
          refreshProvider: 'mistral-vibe'
        },
        { timeoutMs: 35_000 }
      )
      if (request !== generation.current) {
        return
      }
      setKnown(snapshot.rateLimits?.mistralVibeAuthConfigured !== undefined)
      if (host.kind === 'local' && snapshot.rateLimits) {
        useAppStore.setState({ rateLimits: snapshot.rateLimits })
      } else {
        setRemote(snapshot.rateLimits)
      }
    } catch {
      if (request !== generation.current) {
        return
      }
      setRemote(null)
      setKnown(false)
      setError(
        t(
          'auto.components.stats.MistralVibeUsagePane.error',
          'Could not read Mistral Vibe usage from this host. Check the connection and host version, then retry.'
        )
      )
    } finally {
      if (request === generation.current) {
        setPending(false)
      }
    }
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
      const store = useAppStore.getState()
      store.openSettingsTarget({
        pane: 'accounts',
        repoId: null,
        sectionId: 'accounts-mistral-vibe',
        hostScope: host
      })
      store.openSettingsPage()
    }
  }
}
