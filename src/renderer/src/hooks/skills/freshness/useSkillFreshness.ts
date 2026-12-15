import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import { useRemoteSkillDiscoveryIdentity } from '../discovery/use-remote-skill-discovery-identity'
import { useTranslate } from '@/i18n/use-translate'
import {
  DISABLED_FRESHNESS_SNAPSHOT,
  REENABLING_FRESHNESS_SNAPSHOT,
  evictSkillFreshnessForRuntimeEnvironments,
  getSkillFreshnessSnapshotForKey,
  isInitialSkillFreshnessSnapshot,
  planSkillFreshnessForTarget,
  refreshSkillFreshness,
  skillFreshnessEntryKey,
  subscribeSkillFreshnessTarget,
  type SkillFreshnessSnapshot
} from './skill-freshness-store'

export { evictSkillFreshnessForRuntimeEnvironments, refreshSkillFreshness }

function subscribeDisabled(): () => void {
  return () => {}
}

function getDisabledSnapshot(): SkillFreshnessSnapshot {
  return DISABLED_FRESHNESS_SNAPSHOT
}

export type SkillFreshnessState = SkillFreshnessSnapshot & {
  refresh: () => Promise<void>
}

async function skipSkillFreshnessRefresh(): Promise<void> {}

/** Plans `target`'s Orca skills; null (host unknown or not plannable) plans nothing. */
export function useSkillFreshness(target: BundledSkillTarget | null): SkillFreshnessState {
  const t = useTranslate()
  const remoteClientTarget = target?.kind === 'environment' ? target : null
  const { runtimeRevisionKey, remoteHostDisconnected } =
    useRemoteSkillDiscoveryIdentity(remoteClientTarget)
  const activeTarget = remoteHostDisconnected ? null : target
  const targetKey = activeTarget ? skillFreshnessEntryKey(activeTarget, runtimeRevisionKey) : null
  const [latched, setLatched] = useState<{
    key: string | null
    previousKey: string | null
    target: BundledSkillTarget | null
  }>({ key: targetKey, previousKey: targetKey, target: activeTarget })
  if (latched.key !== targetKey) {
    setLatched({ key: targetKey, previousKey: latched.key, target: activeTarget })
  }
  const stableTarget = latched.key === targetKey ? latched.target : activeTarget
  const previousKey = latched.key === targetKey ? latched.previousKey : latched.key
  const subscribe = useCallback(
    (listener: () => void) =>
      stableTarget && targetKey
        ? subscribeSkillFreshnessTarget(stableTarget, targetKey, listener)
        : subscribeDisabled(),
    [stableTarget, targetKey]
  )
  const getSnapshot = useCallback(
    () => (targetKey ? getSkillFreshnessSnapshotForKey(targetKey) : getDisabledSnapshot()),
    [targetKey]
  )
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  // Why an event: `targetKey` is the target's identity, so only a key change re-plans.
  const planTarget = useEffectEvent((prevKey: string | null) => {
    if (stableTarget && targetKey) {
      planSkillFreshnessForTarget(stableTarget, targetKey, prevKey)
    }
  })
  useEffect(() => {
    planTarget(previousKey)
  }, [previousKey, targetKey])

  const refresh = useCallback(
    () => (stableTarget ? refreshSkillFreshness(true, stableTarget) : skipSkillFreshnessRefresh()),
    [stableTarget]
  )

  if (remoteHostDisconnected && target) {
    return {
      targetKey: skillFreshnessEntryKey(target, runtimeRevisionKey),
      plan: null,
      unsupported: null,
      loading: false,
      error: t(
        'auto.hooks.skills.hostDisconnected',
        'Could not reach the selected host to check installed skills.'
      ),
      refresh: skipSkillFreshnessRefresh
    }
  }

  const awaitingInitialScan =
    targetKey !== null && isInitialSkillFreshnessSnapshot(targetKey, current)

  return {
    ...(awaitingInitialScan || (targetKey !== null && current.targetKey !== targetKey)
      ? REENABLING_FRESHNESS_SNAPSHOT
      : current),
    refresh
  }
}
