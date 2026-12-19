import { useCallback, useEffect, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AcpRegistryCatalog,
  AcpRegistryCatalogAgent
} from '../../../../../../shared/agent-launch/custom-acp/acp-registry-agent-catalog'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { reloadHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents-sync'

// The host's first registry read waits on the CDN; later reads answer from its hourly cache.
const LIST_TIMEOUT_MS = 90_000
// An install or removal runs on the host; its progress is read back at this pace until it ends.
const PROGRESS_MS = 1_000

const ENDED = new Set(['succeeded', 'failed', 'cancelled'])

const installedKey = (catalog: AcpRegistryCatalog): string =>
  catalog.agents
    .flatMap(({ installed }) => (installed ? [`${installed.agent}@${installed.version}`] : []))
    .join(' ')

export function acpRegistryOperationRunning(agent: AcpRegistryCatalogAgent): boolean {
  return agent.operation !== null && !ENDED.has(agent.operation.phase)
}

type CatalogRead = { catalog: AcpRegistryCatalog } | { error: string }

async function readCatalog(target: RuntimeClientTarget): Promise<CatalogRead> {
  try {
    return {
      catalog: await callRuntimeRpc<AcpRegistryCatalog>(target, 'acpRegistry.list', undefined, {
        timeoutMs: LIST_TIMEOUT_MS
      })
    }
  } catch (failure) {
    return { error: failure instanceof Error ? failure.message : String(failure) }
  }
}

type CatalogView = { key: string; catalog: AcpRegistryCatalog | null; error: string | null }

const targetKeyOf = (target: RuntimeClientTarget): string =>
  target.kind === 'local' ? '' : target.environmentId

/** The ACP Registry as `target` lists it, read while `open`, with Install and Remove on that host. */
export function useAcpRegistryCatalog(target: RuntimeClientTarget, open: boolean) {
  const targetKey = targetKeyOf(target)
  const [view, setView] = useState<CatalogView>({ key: targetKey, catalog: null, error: null })
  const [loading, setLoading] = useState(false)
  const targetRef = useRef(target)
  const requestRef = useRef(0)
  // Each host's installed set as last read, kept while hidden so a change made meanwhile still shows.
  const installedRef = useRef(new Map<string, string>())
  // A view read for another host is not shown while this host's first read is out.
  const current = view.key === targetKey ? view : { catalog: null, error: null }

  useEffect(() => {
    targetRef.current = target
  })

  const refresh = useCallback(async (): Promise<void> => {
    const request = ++requestRef.current
    const readTarget = targetRef.current
    const key = targetKeyOf(readTarget)
    setLoading(true)
    const read = await readCatalog(readTarget)
    if (request !== requestRef.current) {
      return
    }
    setLoading(false)
    if ('error' in read) {
      setView((previous) => ({
        key,
        catalog: previous.key === key ? previous.catalog : null,
        error: read.error
      }))
      return
    }
    // New chat menus list the host's agents from their own read; an install or removal changes them.
    const installed = installedKey(read.catalog)
    const baseline = installedRef.current.get(key)
    if (baseline !== undefined && baseline !== installed) {
      void reloadHostStructuredAgents(readTarget)
    }
    installedRef.current.set(key, installed)
    setView({ key, catalog: read.catalog, error: null })
  }, [])

  useEffect(() => {
    if (open) {
      void refresh()
    }
  }, [open, refresh, targetKey])

  const running = current.catalog?.agents.some(acpRegistryOperationRunning) === true
  useEffect(() => {
    if (!open || !running) {
      return
    }
    // One read at a time: a read slower than the pace would otherwise be superseded by the next.
    let reading = false
    return installWindowVisibilityInterval({
      run: () => {
        if (reading) {
          return
        }
        reading = true
        void refresh().finally(() => {
          reading = false
        })
      },
      intervalMs: PROGRESS_MS
    })
  }, [open, running, refresh])

  const act = useCallback(
    async (method: 'acpRegistry.install' | 'acpRegistry.remove', id: string): Promise<void> => {
      const actTarget = targetRef.current
      const key = targetKeyOf(actTarget)
      try {
        await callRuntimeRpc(actTarget, method, { id })
      } catch (failure) {
        if (targetKeyOf(targetRef.current) !== key) {
          return
        }
        const message = failure instanceof Error ? failure.message : String(failure)
        setView((previous) => ({
          key,
          catalog: previous.key === key ? previous.catalog : null,
          error: message
        }))
        return
      }
      await refresh()
    },
    [refresh]
  )

  return {
    catalog: current.catalog,
    error: current.error,
    loading,
    refresh,
    install: (id: string) => act('acpRegistry.install', id),
    remove: (id: string) => act('acpRegistry.remove', id)
  }
}
