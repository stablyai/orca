import { summarizeBundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-summary'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  planBundledSkillsOnTarget,
  type BundledSkillPlanResult
} from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import { INSTALLED_AGENT_SKILLS_CHANGED_EVENT } from '../discovery/installed-agent-skills-change-event'
import {
  DISABLED_FRESHNESS_SNAPSHOT,
  IDLE_SKILL_FRESHNESS as IDLE,
  REENABLING_FRESHNESS_SNAPSHOT,
  skillFreshnessEntryKey,
  type SkillFreshnessSnapshot
} from './skill-freshness-snapshot'

export {
  DISABLED_FRESHNESS_SNAPSHOT,
  REENABLING_FRESHNESS_SNAPSHOT,
  skillFreshnessEntryKey,
  type SkillFreshnessSnapshot
}

// Alt-tab fires focus repeatedly; briefly reuse a completed plan to avoid re-reading and re-hashing every target.
const FOCUS_RESCAN_COOLDOWN_MS = 15_000

type TargetFreshnessEntry = {
  target: BundledSkillTarget
  targetKey: string
  snapshot: SkillFreshnessSnapshot
  cachedPlan: { result: BundledSkillPlanResult; revision: number } | null
  pendingPlan: Promise<BundledSkillPlanResult> | null
  invalidationRevision: number
  lastCompletedScanAt: number
  refreshSequence: number
  scheduledFocusRescan: number | null
  pendingReenableRefresh: Promise<void> | null
  subscribers: Set<() => void>
}

// Keyed per target (plus remote revision/epoch) so Settings never clobbers the main window's plan.
const entriesByTargetKey = new Map<string, TargetFreshnessEntry>()
const initialSnapshotsByTargetKey = new Map<string, SkillFreshnessSnapshot>()
let totalSubscribers = 0

export function isInitialSkillFreshnessSnapshot(
  targetKey: string,
  snapshot: SkillFreshnessSnapshot
): boolean {
  return snapshot === initialSnapshotsByTargetKey.get(targetKey)
}

export function getSkillFreshnessSnapshotForKey(targetKey: string): SkillFreshnessSnapshot {
  const existing = entriesByTargetKey.get(targetKey)
  if (existing) {
    return existing.snapshot
  }
  let initial = initialSnapshotsByTargetKey.get(targetKey)
  if (!initial) {
    initial = Object.freeze({ ...IDLE, targetKey })
    initialSnapshotsByTargetKey.set(targetKey, initial)
  }
  return initial
}

function getOrCreateEntry(target: BundledSkillTarget, targetKey: string): TargetFreshnessEntry {
  const existing = entriesByTargetKey.get(targetKey)
  if (existing) {
    existing.target = target
    return existing
  }
  const entry: TargetFreshnessEntry = {
    target,
    targetKey,
    snapshot: { ...IDLE, targetKey },
    cachedPlan: null,
    pendingPlan: null,
    invalidationRevision: 0,
    lastCompletedScanAt: 0,
    refreshSequence: 0,
    scheduledFocusRescan: null,
    pendingReenableRefresh: null,
    subscribers: new Set()
  }
  entriesByTargetKey.set(targetKey, entry)
  return entry
}

function publishSnapshot(entry: TargetFreshnessEntry, next: SkillFreshnessSnapshot): void {
  if (
    entry.snapshot.targetKey === next.targetKey &&
    entry.snapshot.plan === next.plan &&
    entry.snapshot.unsupported === next.unsupported &&
    entry.snapshot.loading === next.loading &&
    entry.snapshot.error === next.error
  ) {
    return
  }
  entry.snapshot = next
  for (const subscriber of entry.subscribers) {
    subscriber()
  }
}

async function loadPlan(
  entry: TargetFreshnessEntry,
  force: boolean,
  sequence: number
): Promise<BundledSkillPlanResult | null> {
  if (force) {
    entry.invalidationRevision += 1
  }
  const targetRevision = entry.invalidationRevision
  for (;;) {
    if (entriesByTargetKey.get(entry.targetKey) !== entry || entry.refreshSequence !== sequence) {
      return null
    }
    if (entry.cachedPlan && entry.cachedPlan.revision >= targetRevision) {
      return entry.cachedPlan.result
    }
    if (!entry.pendingPlan) {
      const requestRevision = entry.invalidationRevision
      const request = planBundledSkillsOnTarget(entry.target, {})
        .then((result) => {
          // Never let an evicted/superseded request overwrite a newer peer's or revision's cache.
          if (
            entry.pendingPlan === request &&
            requestRevision === entry.invalidationRevision &&
            entriesByTargetKey.get(entry.targetKey) === entry
          ) {
            entry.cachedPlan = { result, revision: requestRevision }
            entry.lastCompletedScanAt = Date.now()
          }
          return result
        })
        .finally(() => {
          if (entry.pendingPlan === request) {
            entry.pendingPlan = null
          }
        })
      entry.pendingPlan = request
    }
    const result = await entry.pendingPlan
    if (entriesByTargetKey.get(entry.targetKey) !== entry || entry.refreshSequence !== sequence) {
      return result
    }
  }
}

function clearFocusRescan(entry: TargetFreshnessEntry): void {
  if (entry.scheduledFocusRescan !== null) {
    window.clearTimeout(entry.scheduledFocusRescan)
    entry.scheduledFocusRescan = null
  }
}

async function refreshEntryPlan(entry: TargetFreshnessEntry, force: boolean): Promise<void> {
  clearFocusRescan(entry)
  const { targetKey } = entry
  const sequence = ++entry.refreshSequence
  // An invalidated digest must stop authorizing Update even if its replacement fails.
  publishSnapshot(entry, { ...IDLE, targetKey, loading: true })
  try {
    const result = await loadPlan(entry, force, sequence)
    if (
      result !== null &&
      sequence === entry.refreshSequence &&
      entriesByTargetKey.get(targetKey) === entry
    ) {
      publishSnapshot(
        entry,
        result.kind === 'plan'
          ? { ...IDLE, targetKey, plan: result.plan }
          : { ...IDLE, targetKey, unsupported: result.reason }
      )
    }
  } catch (cause) {
    if (sequence === entry.refreshSequence && entriesByTargetKey.get(targetKey) === entry) {
      publishSnapshot(entry, {
        ...IDLE,
        targetKey,
        error: readIpcErrorDetail(cause) ?? 'Could not inspect Orca skills.'
      })
    }
  }
}

function matchesEnvironmentTargetKey(key: string, baseKey: string): boolean {
  return key === baseKey || key.startsWith(`${baseKey}@`)
}

/** Explicit refreshes update the shared verdict without mounting the hook. */
export async function refreshSkillFreshness(
  force = true,
  target?: BundledSkillTarget | null
): Promise<void> {
  const baseKey = target ? bundledSkillTargetKey(target) : null
  const matching = [...entriesByTargetKey.values()].filter(
    (entry) =>
      entry.subscribers.size > 0 &&
      (baseKey === null || matchesEnvironmentTargetKey(entry.targetKey, baseKey))
  )
  await Promise.all(matching.map((entry) => refreshEntryPlan(entry, force)))
}

/** Drops cached freshness plans for removed or re-paired remote servers without probing removed hosts. */
export function evictSkillFreshnessForRuntimeEnvironments(environmentIds: Iterable<string>): void {
  for (const environmentId of environmentIds) {
    const baseKey = bundledSkillTargetKey({ kind: 'environment', environmentId })
    for (const key of initialSnapshotsByTargetKey.keys()) {
      if (matchesEnvironmentTargetKey(key, baseKey)) {
        initialSnapshotsByTargetKey.delete(key)
      }
    }
    for (const [key, entry] of entriesByTargetKey.entries()) {
      if (!matchesEnvironmentTargetKey(key, baseKey)) {
        continue
      }
      clearFocusRescan(entry)
      entry.cachedPlan = null
      entry.pendingPlan = null
      entry.invalidationRevision += 1
      entry.refreshSequence += 1
      publishSnapshot(entry, { ...IDLE, targetKey: key })
      if (entry.subscribers.size === 0) {
        entriesByTargetKey.delete(key)
      }
    }
  }
}

function onWindowFocus(): void {
  for (const entry of entriesByTargetKey.values()) {
    if (entry.subscribers.size === 0) {
      continue
    }
    const cooldownRemaining = FOCUS_RESCAN_COOLDOWN_MS - (Date.now() - entry.lastCompletedScanAt)
    if (cooldownRemaining <= 0) {
      void refreshEntryPlan(entry, true)
      continue
    }
    if (
      !entry.snapshot.plan ||
      !summarizeBundledSkillPlan(entry.snapshot.plan).hasWork ||
      entry.scheduledFocusRescan !== null
    ) {
      continue
    }
    // Retract potentially stale update authority immediately, but coalesce rapid alt-tabs into one trailing scan.
    publishSnapshot(entry, { ...IDLE, targetKey: entry.targetKey, loading: true })
    entry.scheduledFocusRescan = window.setTimeout(
      () => {
        entry.scheduledFocusRescan = null
        void refreshEntryPlan(entry, true)
      },
      Math.min(cooldownRemaining, FOCUS_RESCAN_COOLDOWN_MS)
    )
  }
}

function onInstalledSkillsChanged(): void {
  void refreshSkillFreshness(true)
}

export function subscribeSkillFreshnessTarget(
  target: BundledSkillTarget,
  targetKey: string,
  subscriber: () => void
): () => void {
  const entry = getOrCreateEntry(target, targetKey)
  entry.subscribers.add(subscriber)
  totalSubscribers += 1
  if (totalSubscribers === 1) {
    window.addEventListener('focus', onWindowFocus)
    window.addEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, onInstalledSkillsChanged)
  }
  return () => {
    entry.subscribers.delete(subscriber)
    if (entry.subscribers.size === 0) {
      if (entry.scheduledFocusRescan !== null) {
        clearFocusRescan(entry)
        // Clear the deferred-rescan loading flag so a later mount for the same key will re-scan.
        entry.snapshot = { ...IDLE, targetKey: entry.targetKey }
      }
      if (entry.target.kind === 'environment') {
        entriesByTargetKey.delete(entry.targetKey)
        initialSnapshotsByTargetKey.delete(entry.targetKey)
      }
    }
    totalSubscribers = Math.max(0, totalSubscribers - 1)
    if (totalSubscribers === 0) {
      window.removeEventListener('focus', onWindowFocus)
      window.removeEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, onInstalledSkillsChanged)
    }
  }
}

export function planSkillFreshnessForTarget(
  target: BundledSkillTarget,
  targetKey: string,
  previousKey: string | null
): void {
  const entry = getOrCreateEntry(target, targetKey)
  if (previousKey !== entry.targetKey) {
    if (previousKey === null) {
      entry.pendingReenableRefresh ??= refreshEntryPlan(entry, true).finally(() => {
        entry.pendingReenableRefresh = null
      })
      return
    }
    if (!entry.cachedPlan && !entry.pendingPlan) {
      void refreshEntryPlan(entry, true)
      return
    }
  }
  if (!entry.snapshot.plan && !entry.snapshot.unsupported && !entry.snapshot.loading) {
    void refreshEntryPlan(entry, false)
  }
}
