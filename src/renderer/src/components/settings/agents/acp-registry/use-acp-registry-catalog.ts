import { useCallback, useEffect, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AcpRegistryCatalog,
  AcpRegistryCatalogAgent
} from '../../../../../../shared/agent-launch/custom-acp/acp-registry-agent-catalog'
import type { ManagedRuntimeOperation } from '../../../../../../shared/agent-launch/installation/managed-runtime-install'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { reloadHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents-sync'

// The host's first registry read waits on the CDN; later reads answer from its hourly cache.
const LIST_TIMEOUT_MS = 90_000
// An install or removal runs on the host; its progress is read back at this pace until it ends.
const PROGRESS_MS = 1_000

const ENDED = new Set(['succeeded', 'failed', 'cancelled'])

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

type AcpRegistryAction = 'acpRegistry.install' | 'acpRegistry.remove'

/** Starts an install or removal and follows the host's operation to its end; resolves the failed
 *  one, `unknown` when the host no longer has its outcome, else null. */
async function acpRegistryActionToEnd(
  target: RuntimeClientTarget,
  method: AcpRegistryAction,
  id: string,
  onStarted?: () => void
): Promise<ManagedRuntimeOperation | 'unknown' | null> {
  const { operation } = await callRuntimeRpc<{ operation?: ManagedRuntimeOperation | null }>(
    target,
    method,
    { id }
  )
  onStarted?.()
  let latest = operation
  // Read by id, not from the listing, so a delisted agent's operation is still followed to its end.
  while (latest && !ENDED.has(latest.phase)) {
    await new Promise((resolve) => setTimeout(resolve, PROGRESS_MS))
    const read = await callRuntimeRpc<{ operation: ManagedRuntimeOperation | null }>(
      target,
      'acpRegistry.operation',
      { id }
    )
    if (read.operation?.id !== latest.id) {
      return 'unknown'
    }
    latest = read.operation
  }
  return !latest ? 'unknown' : latest.phase === 'failed' ? latest : null
}

/** Remove for a custom agent row that came from the registry; `error` is the last removal's failure. */
export function useAcpRegistryAgentRemoval() {
  const t = useTranslate()
  const [error, setError] = useState<string | null>(null)
  const remove = (registryId: string): void => {
    setError(null)
    void acpRegistryActionToEnd({ kind: 'local' }, 'acpRegistry.remove', registryId)
      .then(
        (failed) =>
          failed &&
          setError(
            failed === 'unknown'
              ? t(
                  'settings.agents.acpRegistry.removalUnknown',
                  'Orca couldn’t confirm the removal finished.'
                )
              : (failed.error ?? t('settings.agents.acpRegistry.failed', 'It didn’t finish.'))
          ),
        (failure: unknown) => {
          console.error('Failed to remove ACP registry agent:', failure)
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      )
      .then(() => reloadHostStructuredAgents())
  }
  return { error, remove }
}

type CatalogView = { key: string; catalog: AcpRegistryCatalog | null; error: string | null }

const targetKeyOf = (target: RuntimeClientTarget): string =>
  target.kind === 'local' ? '' : target.environmentId

/** The ACP Registry as `target` lists it, read while `open`, with Install and Remove on that host. */
export function useAcpRegistryCatalog(target: RuntimeClientTarget, open: boolean) {
  const t = useTranslate()
  const targetKey = targetKeyOf(target)
  const [view, setView] = useState<CatalogView>({ key: targetKey, catalog: null, error: null })
  const [loading, setLoading] = useState(false)
  const targetRef = useRef(target)
  const requestRef = useRef(0)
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
    // A failed fetch with no cache lists nothing; keep the rows last read instead.
    if ('error' in read || (read.catalog.error && read.catalog.agents.length === 0)) {
      const error = 'error' in read ? read.error : (read.catalog.error ?? null)
      setView((previous) => ({
        key,
        catalog: previous.key === key ? previous.catalog : null,
        error
      }))
      return
    }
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

  // An operation this browser didn't follow to its end (a failed status read, a successor) still
  // changes Chat's agents, so each host seen running reloads them once its listing shows none,
  // even after the view went to another host and came back.
  const owedReloadsRef = useRef(new Set<string>())
  const listed = current.catalog !== null
  useEffect(() => {
    if (!listed) {
      return
    }
    if (running) {
      owedReloadsRef.current.add(targetKey)
    } else if (owedReloadsRef.current.delete(targetKey)) {
      void reloadHostStructuredAgents(targetRef.current)
    }
  }, [listed, running, targetKey])

  const act = useCallback(
    async (method: AcpRegistryAction, id: string): Promise<void> => {
      const actTarget = targetRef.current
      const key = targetKeyOf(actTarget)
      // The listing shows progress; the outcome is read by id, so a delisted agent's still arrives.
      const message = await acpRegistryActionToEnd(
        actTarget,
        method,
        id,
        () => void refresh()
      ).then(
        (failed) =>
          failed === 'unknown'
            ? method === 'acpRegistry.install'
              ? t(
                  'settings.agents.acpRegistry.installUnknown',
                  'Orca couldn’t confirm the installation finished.'
                )
              : t(
                  'settings.agents.acpRegistry.removalUnknown',
                  'Orca couldn’t confirm the removal finished.'
                )
            : failed
              ? (failed.error ?? t('settings.agents.acpRegistry.failed', 'It didn’t finish.'))
              : null,
        (failure: unknown) => (failure instanceof Error ? failure.message : String(failure))
      )
      // New chat menus list the host's agents from their own read; an install or removal changes them.
      void reloadHostStructuredAgents(actTarget)
      if (targetKeyOf(targetRef.current) !== key) {
        return
      }
      await refresh()
      if (message !== null && targetKeyOf(targetRef.current) === key) {
        setView((previous) => ({
          key,
          catalog: previous.key === key ? previous.catalog : null,
          error: message
        }))
      }
    },
    [refresh, t]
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
