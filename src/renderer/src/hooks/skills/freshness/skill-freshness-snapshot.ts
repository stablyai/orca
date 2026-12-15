import type { BundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-plan'
import type { BundledSkillUnsupportedReason } from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'

export type SkillFreshnessSnapshot = {
  /** The host this snapshot describes; a surface on another target never reads it. */
  targetKey: string | null
  plan: BundledSkillPlan | null
  /** Why this host can't be planned: an older server, or an SSH host no server serves yet. */
  unsupported: BundledSkillUnsupportedReason | null
  loading: boolean
  error: string | null
}

export const IDLE_SKILL_FRESHNESS = {
  plan: null,
  unsupported: null,
  loading: false,
  error: null
} as const

export const DISABLED_FRESHNESS_SNAPSHOT: SkillFreshnessSnapshot = Object.freeze({
  ...IDLE_SKILL_FRESHNESS,
  targetKey: null
})

export const REENABLING_FRESHNESS_SNAPSHOT: SkillFreshnessSnapshot = Object.freeze({
  ...IDLE_SKILL_FRESHNESS,
  targetKey: null,
  loading: true
})

export function skillFreshnessEntryKey(
  target: BundledSkillTarget,
  runtimeRevisionKey?: string
): string {
  const baseKey = bundledSkillTargetKey(target)
  return target.kind === 'environment' && runtimeRevisionKey
    ? `${baseKey}@${runtimeRevisionKey}`
    : baseKey
}
