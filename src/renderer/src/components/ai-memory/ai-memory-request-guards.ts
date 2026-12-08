import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemorySearchResult
} from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RelayedWslHostView } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  readRelayedWslHosts,
  subscribeRelayedWslHosts
} from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  consumePendingAiMemoryHostTarget,
  searchAiMemory
} from '@/runtime/ai-memory/ai-memory-client'
import { resolveSettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'

export type SelectedMemoryScope = {
  workspace: string
  project: string
  repoId?: string
  label: string
}

export function scopeKeyOf(scope: SelectedMemoryScope | null): string {
  return scope ? `${scope.workspace}::${scope.project}` : ''
}

export function pickDefaultMemoryScope(
  snapshot: AiMemoryBootstrapSnapshot
): SelectedMemoryScope | null {
  const firstLinked = snapshot.linkedRepos.find((r) => r.link)
  if (firstLinked?.link) {
    return {
      workspace: firstLinked.link.workspace,
      project: firstLinked.link.project,
      repoId: firstLinked.repoId,
      label: firstLinked.repoName
    }
  }
  const firstProject = snapshot.projects[0]
  if (firstProject) {
    return {
      workspace: firstProject.workspace,
      project: firstProject.project,
      label: firstProject.project
    }
  }
  return null
}

export function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function buildAiMemoryHostEnvironments(
  runtimeEnvironments: readonly Pick<PublicKnownRuntimeEnvironment, 'id' | 'name'>[],
  relayedWslHosts: readonly RelayedWslHostView[],
  t: Translate
): { id: string; name: string }[] {
  const seen = new Set(runtimeEnvironments.map((env) => env.id))
  const relayedEntries: { id: string; name: string }[] = []
  for (const host of relayedWslHosts) {
    if (seen.has(host.environmentId)) {
      continue
    }
    seen.add(host.environmentId)
    const machine =
      runtimeEnvironments.find((env) => env.id === host.pairedEnvironmentId)?.name.trim() ||
      host.pairedName
    relayedEntries.push({
      id: host.environmentId,
      name: t('hosts.relayedWsl.label', '{{distro}} on {{machine}}', {
        distro: host.distro,
        machine
      })
    })
  }
  return [...runtimeEnvironments.map((env) => ({ id: env.id, name: env.name })), ...relayedEntries]
}

export function useAiMemoryHostScope() {
  const t = useTranslate()
  const runtimeEnvironments = useAppStore((state) => state.runtimeEnvironments)
  const runtimeEnvironmentCatalogHydrated = useAppStore(
    (state) => state.runtimeEnvironmentCatalogHydrated
  )
  const relayedWslHosts = useSyncExternalStore(
    subscribeRelayedWslHosts,
    readRelayedWslHosts,
    readRelayedWslHosts
  )
  const [hostChoice, setHostChoice] = useState<RuntimeClientTarget | null>(() =>
    consumePendingAiMemoryHostTarget()
  )

  const availableEnvironments = useMemo(
    () => buildAiMemoryHostEnvironments(runtimeEnvironments, relayedWslHosts, t),
    [runtimeEnvironments, relayedWslHosts, t]
  )

  const hostScope = useMemo(
    () =>
      resolveSettingsHostScope({
        choice: hostChoice,
        defaultEnvironmentId: null,
        savedEnvironmentIds: availableEnvironments.map((env) => env.id),
        catalogHydrated: runtimeEnvironmentCatalogHydrated
      }),
    [hostChoice, availableEnvironments, runtimeEnvironmentCatalogHydrated]
  )

  return { hostScope, availableEnvironments, setHostChoice }
}

export function useAiMemorySearch(
  target: RuntimeClientTarget | null,
  scope: { workspace: string; project: string } | null,
  limit?: number
) {
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<AiMemorySearchResult[] | null>(null)
  const [searching, setSearching] = useState(false)
  const searchReqRef = useRef(0)

  const clearSearch = useCallback(() => {
    searchReqRef.current += 1
    setSearching(false)
    setSearchQuery('')
    setSearchResults(null)
  }, [])

  const invalidateSearch = useCallback(() => {
    searchReqRef.current += 1
    setSearching(false)
    setSearchResults(null)
  }, [])

  const runSearch = useCallback(
    async (query: string) => {
      const id = ++searchReqRef.current
      setSearchQuery(query)
      const trimmed = query.trim()
      if (!trimmed || !target || !scope) {
        setSearchResults(null)
        setSearching(false)
        return
      }
      setSearchResults(null)
      setSearching(true)
      try {
        const results = await searchAiMemory(target, {
          workspace: scope.workspace,
          project: scope.project,
          query: trimmed,
          limit
        })
        if (searchReqRef.current !== id) {
          return
        }
        setSearchResults(results)
      } catch (error) {
        if (searchReqRef.current === id) {
          setSearchResults(null)
          toast.error(formatErrorMessage(error))
        }
      }
      if (searchReqRef.current === id) {
        setSearching(false)
      }
    },
    [limit, scope, target]
  )

  return {
    searchQuery,
    setSearchQuery,
    searchResults,
    searching,
    clearSearch,
    invalidateSearch,
    runSearch
  }
}
