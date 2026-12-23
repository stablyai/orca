import { useCallback, useSyncExternalStore } from 'react'
import type { BundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-plan'
import { summarizeBundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-summary'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  planBundledSkillsOnTarget,
  type BundledSkillUnsupportedReason
} from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import type { RuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  bundledSkillRegistration,
  useBundledSkillRegistration
} from '../runtime/use-bundled-skill-registration'
import { INSTALLED_AGENT_SKILLS_CHANGED_EVENT } from '../discovery/installed-agent-skills-change-event'

// Alt-tab fires focus repeatedly; briefly reuse a completed plan to avoid re-reading and re-hashing every target.
const FOCUS_RESCAN_COOLDOWN_MS = 15_000
type SkillFreshnessSnapshot = {
  /** The host this snapshot describes; a surface on another target never reads it. */
  targetKey: string | null
  plan: BundledSkillPlan | null
  /** Why this host can't be planned: an older server, or an SSH host no server serves yet. */
  unsupported: BundledSkillUnsupportedReason | null
  loading: boolean
  error: string | null
}

const IDLE = { plan: null, unsupported: null, loading: false, error: null } as const
const DISABLED: SkillFreshnessSnapshot = { ...IDLE, targetKey: null }
const CHECKING: SkillFreshnessSnapshot = { ...DISABLED, loading: true }
export type SkillFreshnessState = SkillFreshnessSnapshot & {
  registration: RuntimeEnvironmentRegistration | undefined
  refresh: () => Promise<void>
}

// Settings and the update dialog can be on a different host from the active workspace.
const readers = new Map<string, SkillPlanReader>()

class SkillPlanReader {
  private readonly listeners = new Set<() => void>()
  private pending: Promise<void> | null = null
  private dirty = false
  private lastCompletedScanAt = 0
  private scheduledFocusRescan: number | null = null
  readonly key: string
  snapshot: SkillFreshnessSnapshot = CHECKING

  constructor(
    private readonly target: BundledSkillTarget,
    readonly registration: RuntimeEnvironmentRegistration | undefined
  ) {
    this.key = bundledSkillTargetKey(target)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      window.addEventListener('focus', this.onWindowFocus)
      window.addEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, this.onInstalledSkillsChanged)
      if (!this.pending && this.scheduledFocusRescan === null && this.snapshot === CHECKING) {
        void this.refresh()
      }
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size) {
        return
      }
      window.removeEventListener('focus', this.onWindowFocus)
      window.removeEventListener(
        INSTALLED_AGENT_SKILLS_CHANGED_EVENT,
        this.onInstalledSkillsChanged
      )
      // React can replace the last subscription with an equivalent one in the same commit.
      queueMicrotask(() => {
        if (this.listeners.size) {
          return
        }
        this.cancelFocusRescan()
        if (readers.get(this.key) === this) {
          readers.delete(this.key)
        }
      })
    }
  }

  private publish(snapshot: SkillFreshnessSnapshot): void {
    if (snapshot !== this.snapshot) {
      this.snapshot = snapshot
      for (const listener of this.listeners) {
        listener()
      }
    }
  }

  private cancelFocusRescan(): void {
    if (this.scheduledFocusRescan !== null) {
      window.clearTimeout(this.scheduledFocusRescan)
      this.scheduledFocusRescan = null
    }
  }

  private readonly onInstalledSkillsChanged = (): void => {
    void this.refresh()
  }

  private readonly onWindowFocus = (): void => {
    const remaining = FOCUS_RESCAN_COOLDOWN_MS - (Date.now() - this.lastCompletedScanAt)
    if (remaining <= 0) {
      void this.refresh()
    } else if (this.snapshot.plan && summarizeBundledSkillPlan(this.snapshot.plan).hasWork) {
      // Withdraw stale update authority at once, then coalesce rapid focus changes.
      this.publish(CHECKING)
      this.scheduledFocusRescan = window.setTimeout(
        this.onInstalledSkillsChanged,
        Math.min(remaining, FOCUS_RESCAN_COOLDOWN_MS)
      )
    }
  }

  refresh(): Promise<void> {
    this.cancelFocusRescan()
    this.dirty = true
    this.publish(CHECKING)
    this.pending ??= Promise.resolve().then(() => this.scan())
    return this.pending
  }

  private async scan(): Promise<void> {
    try {
      while (this.dirty && this.listeners.size) {
        this.dirty = false
        let snapshot: SkillFreshnessSnapshot
        try {
          const result = await planBundledSkillsOnTarget(this.target, {})
          this.lastCompletedScanAt = Date.now()
          snapshot =
            result.kind === 'plan'
              ? { ...IDLE, targetKey: this.key, plan: result.plan }
              : { ...IDLE, targetKey: this.key, unsupported: result.reason }
        } catch (cause) {
          snapshot = {
            ...IDLE,
            targetKey: this.key,
            error: readIpcErrorDetail(cause) ?? 'Could not inspect Orca skills.'
          }
        }
        // A change during a read invalidates its digest, even when the next read fails.
        if (!this.dirty) {
          this.publish(snapshot)
        }
      }
    } finally {
      this.pending = null
    }
  }
}

export async function refreshSkillFreshness(target: BundledSkillTarget | null): Promise<void> {
  if (target) {
    const reader = readers.get(bundledSkillTargetKey(target))
    if (reader && reader.registration === bundledSkillRegistration(target)) {
      await reader.refresh()
    }
  }
}

export function useSkillFreshness(target: BundledSkillTarget | null): SkillFreshnessState {
  const registration = useBundledSkillRegistration(target)
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!target) {
        return () => {}
      }
      const key = bundledSkillTargetKey(target)
      let reader = readers.get(key)
      if (!reader || reader.registration !== registration) {
        reader = new SkillPlanReader(target, registration)
        readers.set(key, reader)
      }
      return reader.subscribe(listener)
    },
    [target, registration]
  )
  const snapshot = useSyncExternalStore(
    subscribe,
    () => {
      if (!target) {
        return DISABLED
      }
      const reader = readers.get(bundledSkillTargetKey(target))
      return reader && reader.registration === registration ? reader.snapshot : CHECKING
    },
    () => DISABLED
  )
  return { ...snapshot, registration, refresh: () => refreshSkillFreshness(target) }
}
