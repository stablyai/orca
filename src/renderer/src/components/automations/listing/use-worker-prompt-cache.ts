import React from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseWorkerPromptCacheResult } from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'
import {
  automationAuthorityCatalogKey,
  type AutomationHostCatalogEntry
} from '../hosts/automation-host-catalog-types'
import type { WorkerPromptCacheHost } from '../runs/automation-prompt-cache-model'

// Covers a Dispatch's 90 s settle delay before the host records it.
const RECHECK_DELAY_MS = 30_000
const MAX_RECHECKS = 4

type Authority = { key: string; label: string; target: RuntimeClientTarget }

/** Each answering host once: its workers run on that host's Orca, whatever host they work on. */
export function workerAuthorities(entries: readonly AutomationHostCatalogEntry[]): Authority[] {
  const byKey = new Map<string, Authority>()
  for (const entry of entries) {
    const { authority } = entry.stableRef
    if (
      entry.catalogState === 'removed' ||
      entry.querySupport === 'incompatible' ||
      entry.authorityHealth === 'unavailable' ||
      entry.authorityHealth === 'incompatible'
    ) {
      continue
    }
    const key = automationAuthorityCatalogKey(authority)
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        label: entry.authorityLabel,
        target:
          authority.kind === 'runtime'
            ? { kind: 'environment', environmentId: authority.environmentId }
            : { kind: 'local' }
      })
    }
  }
  return [...byKey.values()]
}

/** Worker hit rates from every listed host; a host that fails or predates the method adds none. */
export function useWorkerPromptCache(
  entries: readonly AutomationHostCatalogEntry[],
  /** Bumped when the person asks (opens the report): that read may wake an idle host. */
  refreshKey: number
): readonly WorkerPromptCacheHost[] {
  // A string, so a re-listed catalog naming the same hosts does not fetch again.
  const authoritiesJson = JSON.stringify(workerAuthorities(entries))
  const [hosts, setHosts] = React.useState<readonly WorkerPromptCacheHost[]>([])
  // A host still recording when it answered is asked again, a few times per refresh or host set.
  const budgetKey = `${refreshKey}\u0000${authoritiesJson}`
  const [recheck, setRecheck] = React.useState({ key: budgetKey, count: 0 })
  const rechecks = recheck.key === budgetKey ? recheck.count : 0
  const pending = hosts.some((host) => host.pending)
  React.useEffect(() => {
    if (!pending || rechecks >= MAX_RECHECKS) {
      return
    }
    const timer = setTimeout(
      () => setRecheck({ key: budgetKey, count: rechecks + 1 }),
      RECHECK_DELAY_MS
    )
    return () => clearTimeout(timer)
  }, [pending, rechecks, budgetKey])
  const askedRefreshKey = React.useRef(0)
  React.useEffect(() => {
    let cancelled = false
    // Only the person's own refresh may wake a host Orca stopped idle (#46567).
    const asked = refreshKey !== askedRefreshKey.current
    askedRefreshKey.current = refreshKey
    const options = asked ? { wake: true } : { background: true }
    const authorities: Authority[] = JSON.parse(authoritiesJson)
    void Promise.all(
      authorities.map(async ({ key, label, target }) => {
        try {
          const result = await callRuntimeRpc<unknown>(
            target,
            'automation.workerPromptCache',
            undefined,
            options
          )
          return [{ authorityKey: key, hostLabel: label, ...parseWorkerPromptCacheResult(result) }]
        } catch {
          return []
        }
      })
    ).then((results) => {
      if (!cancelled) {
        setHosts(results.flat())
      }
    })
    return () => {
      cancelled = true
    }
  }, [authoritiesJson, refreshKey, rechecks])
  // Until a changed host selection answers, keep only the earlier answers of hosts still selected.
  return React.useMemo(() => {
    const authorities: Authority[] = JSON.parse(authoritiesJson)
    const selected = new Set(authorities.map((authority) => authority.key))
    return hosts.filter((host) => selected.has(host.authorityKey))
  }, [authoritiesJson, hosts])
}
