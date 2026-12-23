import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/index'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  hiddenDuplicateOpenCodeId,
  OPENCODE_INSTALL_NOT_DUPLICATE,
  type OpenCodeDuplicateInstall
} from '../../../../../../shared/agent-launch/picker/opencode-duplicate-picker'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentDetectionTarget } from './useDetectedAgents'

const LOCAL_TARGET: AgentDetectionTarget = { kind: 'local' }
const CACHE_TTL_MS = 30_000
const MAX_CACHE_ENTRIES = 64

type CacheEntry = {
  value: OpenCodeDuplicateInstall
  expiresAt: number
}

const duplicateCache = new Map<string, CacheEntry>()
const duplicateInFlight = new Map<string, Promise<OpenCodeDuplicateInstall>>()
const invalidationListeners = new Set<() => void>()
let cacheEpoch = 0

function bothOpenCodeDetected(detectedIds: readonly string[] | null | undefined): boolean {
  return Boolean(detectedIds?.includes('opencode') && detectedIds?.includes('opencode2'))
}

function targetCacheKey(
  kind: AgentDetectionTarget['kind'] | undefined,
  targetId: string,
  worktreeId: string
): string | null {
  if (kind === 'local') {
    return `local:${targetId}`
  }
  if (kind === 'runtime' && targetId) {
    return `runtime:${targetId}:${worktreeId}`
  }
  return null
}

function readCachedDuplicate(key: string): OpenCodeDuplicateInstall | null {
  const entry = duplicateCache.get(key)
  if (!entry) {
    return null
  }
  if (entry.expiresAt <= Date.now()) {
    duplicateCache.delete(key)
    return null
  }
  return entry.value
}

function storeCachedDuplicate(key: string, value: OpenCodeDuplicateInstall): void {
  const now = Date.now()
  for (const [entryKey, entry] of duplicateCache) {
    if (entry.expiresAt <= now) {
      duplicateCache.delete(entryKey)
    }
  }
  if (duplicateCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = duplicateCache.keys().next().value
    if (oldestKey !== undefined) {
      duplicateCache.delete(oldestKey)
    }
  }
  duplicateCache.set(key, { value, expiresAt: now + CACHE_TTL_MS })
}

export function invalidateOpenCodeDuplicateCache(
  scope?: { kind: 'local' } | { kind: 'runtime'; environmentId?: string }
): void {
  const matches = (key: string): boolean => {
    if (!scope) {
      return true
    }
    if (scope.kind === 'local') {
      return key.startsWith('local:')
    }
    return scope.environmentId
      ? key.startsWith(`runtime:${scope.environmentId}:`)
      : key.startsWith('runtime:')
  }
  let changed = false
  for (const key of duplicateCache.keys()) {
    if (matches(key)) {
      duplicateCache.delete(key)
      changed = true
    }
  }
  for (const key of duplicateInFlight.keys()) {
    if (matches(key)) {
      duplicateInFlight.delete(key)
      changed = true
    }
  }
  cacheEpoch += 1
  if (changed) {
    for (const listener of invalidationListeners) {
      listener()
    }
  }
}

async function readDuplicate(target: AgentDetectionTarget): Promise<OpenCodeDuplicateInstall> {
  if (target.kind === 'ssh') {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  if (target.kind === 'runtime') {
    return callRuntimeRpc<OpenCodeDuplicateInstall>(
      { kind: 'environment', environmentId: target.environmentId },
      'preflight.openCodeDuplicateInstall',
      target.worktreeId ? { worktreeId: target.worktreeId } : undefined,
      { background: true }
    )
  }
  const read = window.api?.preflight?.openCodeDuplicateInstall
  if (!read) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  const context = getLocalAgentPreflightContext(
    useAppStore.getState(),
    undefined,
    undefined,
    target.worktreeId
  )
  return read(context)
}

function fetchDuplicateCached(
  key: string,
  target: AgentDetectionTarget
): Promise<OpenCodeDuplicateInstall> {
  const cached = readCachedDuplicate(key)
  if (cached) {
    return Promise.resolve(cached)
  }
  const existing = duplicateInFlight.get(key)
  if (existing) {
    return existing
  }
  const epochAtStart = cacheEpoch
  const pending = readDuplicate(target)
    .then((next) => {
      const normalized = next?.duplicate ? next : OPENCODE_INSTALL_NOT_DUPLICATE
      if (epochAtStart === cacheEpoch) {
        storeCachedDuplicate(key, normalized)
      }
      return normalized
    })
    .catch(() => OPENCODE_INSTALL_NOT_DUPLICATE)
    .finally(() => {
      if (duplicateInFlight.get(key) === pending) {
        duplicateInFlight.delete(key)
      }
    })
  duplicateInFlight.set(key, pending)
  return pending
}

function detectionTargetFrom(
  kind: AgentDetectionTarget['kind'] | undefined,
  targetId: string,
  worktreeId: string
): AgentDetectionTarget | undefined {
  if (kind === 'runtime') {
    return { kind, environmentId: targetId, ...(worktreeId ? { worktreeId } : {}) }
  }
  if (kind === 'ssh') {
    return { kind, connectionId: targetId }
  }
  if (kind === 'local') {
    return { kind, ...(targetId ? { worktreeId: targetId } : {}) }
  }
  return undefined
}

/** Picker-only: both OpenCode ids stay in the detection inventory. */
export function useOpenCodeDuplicateInstall(
  detectedIds: readonly string[] | null | undefined,
  target: AgentDetectionTarget | undefined
): OpenCodeDuplicateInstall {
  const both = bothOpenCodeDetected(detectedIds)
  const kind = target?.kind
  const targetId =
    target?.kind === 'runtime'
      ? target.environmentId
      : target?.kind === 'ssh'
        ? target.connectionId
        : target?.kind === 'local'
          ? (target.worktreeId ?? '')
          : ''
  const worktreeId = target?.kind === 'runtime' ? (target.worktreeId ?? '') : ''
  const cacheKey = both ? targetCacheKey(kind, targetId, worktreeId) : null
  const [revision, setRevision] = useState(0)
  const [resolvedState, setResolvedState] = useState<{
    key: string | null
    value: OpenCodeDuplicateInstall
  }>(() => ({
    key: cacheKey,
    value: (cacheKey ? readCachedDuplicate(cacheKey) : null) ?? OPENCODE_INSTALL_NOT_DUPLICATE
  }))

  useEffect(() => {
    if (!both || !cacheKey) {
      return
    }
    const onInvalidate = () => setRevision((count) => count + 1)
    invalidationListeners.add(onInvalidate)
    return () => {
      invalidationListeners.delete(onInvalidate)
    }
  }, [both, cacheKey])

  useEffect(() => {
    const resolved = detectionTargetFrom(kind, targetId, worktreeId)
    if (!both || !cacheKey || !resolved) {
      return
    }
    const cached = readCachedDuplicate(cacheKey)
    if (cached) {
      setResolvedState((current) =>
        current.key === cacheKey && current.value === cached
          ? current
          : { key: cacheKey, value: cached }
      )
      return
    }
    let cancelled = false
    void fetchDuplicateCached(cacheKey, resolved).then((next) => {
      if (!cancelled) {
        setResolvedState({ key: cacheKey, value: next })
      }
    })
    return () => {
      cancelled = true
    }
  }, [both, cacheKey, kind, targetId, worktreeId, revision])

  if (!both || !cacheKey) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  const cached = readCachedDuplicate(cacheKey)
  if (cached) {
    return cached
  }
  return resolvedState.key === cacheKey ? resolvedState.value : OPENCODE_INSTALL_NOT_DUPLICATE
}

/** Onboarding & Setup guide: hide the duplicate OpenCode id when both names share one install. */
export function useHiddenDuplicateOpenCodeId(
  detectedIds: readonly TuiAgent[] | null | undefined,
  preferred?: TuiAgent | 'blank' | null,
  extraDetectedIds?: Iterable<TuiAgent> | null,
  target: AgentDetectionTarget = LOCAL_TARGET
): 'opencode' | 'opencode2' | null {
  const combined = extraDetectedIds
    ? [...new Set([...(detectedIds ?? []), ...extraDetectedIds])]
    : (detectedIds ?? [])
  const install = useOpenCodeDuplicateInstall(combined, target)
  return hiddenDuplicateOpenCodeId(combined, install, preferred)
}
