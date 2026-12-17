import { normalize } from 'node:path'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { discardPreparedWorktree } from './worktree-preparation-discard'
import { WorktreePreparationLockOwnershipError } from './worktree-preparation-lock'

export {
  hashMachineIdentityTag,
  readCowTemplateMachineIdentity,
  readEffectiveCheckoutConfigFingerprint,
  readEffectiveCheckoutConfigState
} from './worktree-cow-config-fingerprint'

const MAX_COW_TEMPLATES = 4
const COW_TEMPLATE_IDLE_TTL_MS = 30 * 60_000
const COW_INELIGIBLE_TTL_MS = 30 * 60_000
const COW_INELIGIBLE_CACHE_MAX = 128
const COW_DISCARD_RETRY_DELAY_MS = 30_000
const MAX_COW_TEMPLATE_DISCARD_ATTEMPTS = 3

export type CowTemplateEntry = {
  key: string
  repoPath: string
  repoPathKey: string
  workspaceRoot: string
  templatePath: string
  gitDir: string
  commonDir: string
  configFingerprint: string | null
  lockPath: string
  lockReason: string
  headOid: string
  hashLen: 20 | 32
  activeCloners: number
  retired: boolean
  idleTimer: ReturnType<typeof setTimeout> | null
  idleResolvers: (() => void)[]
  ready: Promise<boolean>
  discardPromise: Promise<void> | null
  discardAttempts: number
}

export const cowTemplates = new Map<string, CowTemplateEntry>()
const cowIneligibleUntil = new Map<string, number>()
const pendingCowTemplateDiscards = new Map<string, CowTemplateEntry>()
const inFlightCowTemplateDiscards = new Set<Promise<void>>()
let inFlightCowTemplateBuilds = 0
let discardRetryTimer: ReturnType<typeof setTimeout> | null = null

export function cowTemplatePathKey(value: string): string {
  return normalize(value)
}

export function cowTemplateKey(repoPath: string, workspaceRoot: string): string {
  return `${cowTemplatePathKey(repoPath)}\0${cowTemplatePathKey(workspaceRoot)}`
}

export function beginCowTemplateBuild(): void {
  inFlightCowTemplateBuilds += 1
}

export function endCowTemplateBuild(): void {
  inFlightCowTemplateBuilds = Math.max(0, inFlightCowTemplateBuilds - 1)
}

/** True while any CoW template build, active discard, or retryable failed discard is outstanding. */
export function hasPendingCowTemplateWork(): boolean {
  return (
    inFlightCowTemplateBuilds > 0 ||
    inFlightCowTemplateDiscards.size > 0 ||
    pendingCowTemplateDiscards.size > 0
  )
}

export function isCowTemplateMarkedIneligible(key: string): boolean {
  const expiresAt = cowIneligibleUntil.get(key)
  if (expiresAt === undefined) {
    return false
  }
  if (expiresAt <= Date.now()) {
    cowIneligibleUntil.delete(key)
    return false
  }
  return true
}

export function markCowTemplateIneligible(key: string): void {
  cowIneligibleUntil.delete(key)
  cowIneligibleUntil.set(key, Date.now() + COW_INELIGIBLE_TTL_MS)
  while (cowIneligibleUntil.size > COW_INELIGIBLE_CACHE_MAX) {
    const oldest = cowIneligibleUntil.keys().next()
    if (oldest.done) {
      break
    }
    cowIneligibleUntil.delete(oldest.value)
  }
}

export function clearCowTemplateIdleTimer(entry: CowTemplateEntry): void {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = null
  }
}

export function scheduleCowTemplateIdleEviction(entry: CowTemplateEntry): void {
  clearCowTemplateIdleTimer(entry)
  if (entry.retired || !entry.headOid) {
    return
  }
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = null
    if (!entry.retired && entry.activeCloners === 0) {
      void discardCowTemplateEntry(entry)
    }
  }, COW_TEMPLATE_IDLE_TTL_MS)
  entry.idleTimer.unref?.()
}

function waitForIdleCloners(entry: CowTemplateEntry): Promise<void> {
  if (entry.activeCloners === 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    entry.idleResolvers.push(resolve)
  })
}

export function releaseCowTemplateCloner(entry: CowTemplateEntry): void {
  entry.activeCloners = Math.max(0, entry.activeCloners - 1)
  if (entry.activeCloners === 0) {
    if (entry.idleResolvers.length > 0) {
      const waiters = entry.idleResolvers.splice(0)
      for (const resolve of waiters) {
        resolve()
      }
    }
    scheduleCowTemplateIdleEviction(entry)
  }
}

function scheduleCowDiscardRetry(): void {
  if (discardRetryTimer !== null || pendingCowTemplateDiscards.size === 0) {
    return
  }
  discardRetryTimer = setTimeout(() => {
    discardRetryTimer = null
    void retryPendingCowTemplateDiscards()
  }, COW_DISCARD_RETRY_DELAY_MS)
  discardRetryTimer.unref?.()
}

function runSingleCowTemplateDiscard(entry: CowTemplateEntry): Promise<void> {
  const work = (async (): Promise<void> => {
    await entry.ready.catch(() => {})
    await waitForIdleCloners(entry)
    if (!entry.lockPath) {
      pendingCowTemplateDiscards.delete(entry.templatePath)
      return
    }
    pendingCowTemplateDiscards.set(entry.templatePath, entry)
    entry.discardAttempts += 1
    let disposed = false
    try {
      const outcome = await withRepoRefMaintenancePaused('worktree-prepare-discard', () =>
        discardPreparedWorktree(
          entry.repoPath,
          entry.templatePath,
          { admissionTier: 'background' },
          entry.lockReason,
          entry.lockPath
        )
      )
      disposed = outcome === 'removed' || outcome === 'ownership-lost' || outcome === 'revoked'
    } catch (error) {
      // Lost lock ownership is terminal: stop retrying so maintenance is never blocked forever.
      disposed = error instanceof WorktreePreparationLockOwnershipError
    }
    if (disposed || entry.discardAttempts >= MAX_COW_TEMPLATE_DISCARD_ATTEMPTS) {
      entry.lockPath = ''
      pendingCowTemplateDiscards.delete(entry.templatePath)
    } else {
      // Allow a subsequent retry pass to attempt removal again.
      entry.discardPromise = null
      scheduleCowDiscardRetry()
    }
  })()
  inFlightCowTemplateDiscards.add(work)
  void work.finally(() => {
    inFlightCowTemplateDiscards.delete(work)
  })
  return work
}

export function discardCowTemplateEntry(entry: CowTemplateEntry): Promise<void> {
  entry.retired = true
  clearCowTemplateIdleTimer(entry)
  if (cowTemplates.get(entry.key) === entry) {
    cowTemplates.delete(entry.key)
  }
  // Idempotent: concurrent retirement/eviction callers share one in-flight discard.
  entry.discardPromise ??= runSingleCowTemplateDiscard(entry)
  return entry.discardPromise
}

export async function retryPendingCowTemplateDiscards(repoPathKey?: string): Promise<void> {
  const normalized = repoPathKey ? cowTemplatePathKey(repoPathKey) : null
  const retryable = [...pendingCowTemplateDiscards.values()].filter(
    (entry) => !normalized || entry.repoPathKey === normalized
  )
  await Promise.allSettled(retryable.map((entry) => discardCowTemplateEntry(entry)))
}

export function evictOverflowCowTemplates(protectedKey: string): void {
  while (cowTemplates.size > MAX_COW_TEMPLATES) {
    const oldest = cowTemplates.keys().next()
    if (oldest.done || oldest.value === protectedKey) {
      break
    }
    const victim = cowTemplates.get(oldest.value)
    if (victim) {
      cowTemplates.delete(oldest.value)
      void discardCowTemplateEntry(victim)
    }
  }
}

/** Return a ready, locked CoW template for (repoPath, workspaceRoot) without blocking to build one. */
export function getReadyCowTemplate(
  repoPath: string,
  workspaceRoot: string
): CowTemplateEntry | null {
  const key = cowTemplateKey(repoPath, workspaceRoot)
  if (isCowTemplateMarkedIneligible(key)) {
    return null
  }
  const entry = cowTemplates.get(key)
  if (!entry || entry.retired || !entry.headOid || !entry.lockPath) {
    return null
  }
  // Touch LRU order.
  cowTemplates.delete(key)
  cowTemplates.set(key, entry)
  return entry
}

export async function discardCowTemplatesForRepo(repoPathKey: string): Promise<void> {
  const normalized = cowTemplatePathKey(repoPathKey)
  for (const key of cowIneligibleUntil.keys()) {
    if (key.startsWith(`${normalized}\0`)) {
      cowIneligibleUntil.delete(key)
    }
  }
  const matching = [...cowTemplates.values()].filter((entry) => entry.repoPathKey === normalized)
  await Promise.allSettled(matching.map((entry) => discardCowTemplateEntry(entry)))
  await retryPendingCowTemplateDiscards(normalized)
}

export async function _resetCowTemplatesForTests(): Promise<void> {
  if (discardRetryTimer !== null) {
    clearTimeout(discardRetryTimer)
    discardRetryTimer = null
  }
  const all = [...cowTemplates.values(), ...pendingCowTemplateDiscards.values()]
  cowTemplates.clear()
  cowIneligibleUntil.clear()
  pendingCowTemplateDiscards.clear()
  await Promise.allSettled(all.map((entry) => discardCowTemplateEntry(entry)))
  while (inFlightCowTemplateDiscards.size > 0) {
    await Promise.allSettled(inFlightCowTemplateDiscards)
  }
  pendingCowTemplateDiscards.clear()
  inFlightCowTemplateBuilds = 0
}
