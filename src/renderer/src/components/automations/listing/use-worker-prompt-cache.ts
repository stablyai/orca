import React from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseWorkerPromptCacheResult } from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'
import {
  automationAuthorityCatalogKey,
  type AutomationHostCatalogEntry
} from '../hosts/automation-host-catalog-types'
import type { WorkerPromptCacheHost } from '../runs/automation-prompt-cache-model'

type Authority = { key: string; label: string; target: RuntimeClientTarget }

/** Each answering host once: its workers run on that host's Orca, whatever host they work on. */
function workerAuthorities(entries: readonly AutomationHostCatalogEntry[]): Authority[] {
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
  refreshKey: number
): readonly WorkerPromptCacheHost[] {
  // A string, so a re-listed catalog naming the same hosts does not fetch again.
  const authoritiesJson = JSON.stringify(workerAuthorities(entries))
  const [hosts, setHosts] = React.useState<readonly WorkerPromptCacheHost[]>([])
  React.useEffect(() => {
    let cancelled = false
    const authorities: Authority[] = JSON.parse(authoritiesJson)
    void Promise.all(
      authorities.map(async ({ key, label, target }) => {
        try {
          const result = await callRuntimeRpc<unknown>(target, 'automation.workerPromptCache')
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
  }, [authoritiesJson, refreshKey])
  return hosts
}
