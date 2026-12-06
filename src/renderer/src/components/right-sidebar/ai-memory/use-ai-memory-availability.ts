import { useEffect, useMemo, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getAiMemoryStatus } from '@/runtime/ai-memory/ai-memory-client'
import { useAppStore } from '@/store'
import { getPortsPanelOwnerKey, portsPanelHostForOwnerKey } from '../ports/ports-panel-host'

const CACHE_TTL_MS = 30_000

type CachedAvailability = {
  available: boolean
  checkedAt: number
}

const availabilityCache = new Map<string, CachedAvailability>()
const listeners = new Set<() => void>()

export function aiMemoryTargetKey(target: RuntimeClientTarget | null): string | null {
  if (!target) {
    return null
  }
  return target.kind === 'local' ? 'local' : `env:${target.environmentId}`
}

export function invalidateAiMemoryAvailability(target?: RuntimeClientTarget | null): void {
  const key = target ? aiMemoryTargetKey(target) : null
  if (key) {
    availabilityCache.delete(key)
  } else {
    availabilityCache.clear()
  }
  for (const listener of listeners) {
    listener()
  }
}

export function useWorkspaceAiMemoryTarget(
  activeWorktreeId: string | null
): RuntimeClientTarget | null {
  const ownerKey = useAppStore((state) => getPortsPanelOwnerKey(state, activeWorktreeId))
  const host = useMemo(() => portsPanelHostForOwnerKey(ownerKey), [ownerKey])
  return host.kind === 'endpoint' ? host.target : null
}

export function useRightSidebarAiMemoryAvailable(
  enabled: boolean,
  activeWorktreeId: string | null
): boolean {
  const target = useWorkspaceAiMemoryTarget(enabled ? activeWorktreeId : null)
  const targetKey = aiMemoryTargetKey(target)
  const [revision, setRevision] = useState(0)
  const [available, setAvailable] = useState<boolean>(() => {
    if (!targetKey) {
      return false
    }
    return availabilityCache.get(targetKey)?.available ?? false
  })

  useEffect(() => {
    const onInvalidate = (): void => setRevision((prev) => prev + 1)
    listeners.add(onInvalidate)
    return () => {
      listeners.delete(onInvalidate)
    }
  }, [])

  useEffect(() => {
    if (!enabled || !target || !targetKey) {
      setAvailable(false)
      return
    }
    const cached = availabilityCache.get(targetKey)
    if (cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
      setAvailable(cached.available)
      return
    }

    let cancelled = false
    void getAiMemoryStatus(target)
      .then((status) => {
        if (cancelled) {
          return
        }
        const nextAvailable = status.running || status.installed
        availabilityCache.set(targetKey, { available: nextAvailable, checkedAt: Date.now() })
        setAvailable(nextAvailable)
      })
      .catch(() => {
        if (cancelled) {
          return
        }
        availabilityCache.set(targetKey, { available: false, checkedAt: Date.now() })
        setAvailable(false)
      })

    return () => {
      cancelled = true
    }
  }, [enabled, target, targetKey, revision])

  return available
}
