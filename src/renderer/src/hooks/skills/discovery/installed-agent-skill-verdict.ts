import { relativePathInsideRoot } from '../../../../../shared/file-access/cross-platform-path'
import type {
  DiscoveredSkill,
  SkillDiscoverySource,
  SkillSourceKind
} from '../../../../../shared/skills/discovery/skills'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** Unread roots mean unknown skills, not absent; a never-read root has no cached answer to prevent misleading Install actions. */
export function hasUnreadableAgentSkillSource(
  sources: readonly SkillDiscoverySource[],
  sourceKinds?: readonly SkillSourceKind[]
): boolean {
  return sources.some(
    (source) =>
      source.skippedReason === 'unavailable' &&
      (!sourceKinds || sourceKinds.includes(source.sourceKind))
  )
}

export type InstalledAgentSkillScan = {
  enabled: boolean
  installed: boolean
  /** A scan answered for this target; a cached answer counts. */
  settled: boolean
  /** The scan's own failure, before the advisory below is folded in. */
  error: string | null
  sources: readonly SkillDiscoverySource[]
  sourceKinds?: readonly SkillSourceKind[]
}

export type InstalledAgentSkillVerdict = {
  /** Nothing proves the skill absent, so no surface may render it as undone. */
  installedUnverifiable: boolean
  /** The request itself failed, unlike an unreadable folder, which affects only its readers. */
  scanFailed: boolean
  /** The scan's own failure, else the advisory an unverifiable negative earns. */
  error: string | null
}

/** Doubt negative scans with unread roots or no answer; positive findings and already-held answers remain evidence despite refresh failure. */
export function getInstalledAgentSkillVerdict(
  scan: InstalledAgentSkillScan,
  t: Translate = translate
): InstalledAgentSkillVerdict {
  const installedUnverifiable =
    scan.enabled &&
    !scan.installed &&
    (hasUnreadableAgentSkillSource(scan.sources, scan.sourceKinds) ||
      (!scan.settled && scan.error !== null))
  return {
    installedUnverifiable,
    scanFailed: scan.error !== null,
    error:
      scan.error ??
      (installedUnverifiable
        ? t(
            'auto.hooks.useInstalledAgentSkills.unreadableSkillSource',
            'A skill folder did not respond, so this status may be incomplete.'
          )
        : null)
  }
}

// Why: Claude desktop owns `~/.claude/skills/synced/<bucket>/<name>` copies; they are not Orca feature installs.
export function isClaudeDesktopSyncedSkill(skill: DiscoveredSkill): boolean {
  if (skill.sourceKind !== 'home' || !skill.providers.includes('claude')) {
    return false
  }
  const segments = relativePathInsideRoot(skill.rootPath, skill.directoryPath)?.split('/') ?? []
  return segments.length >= 3 && segments[0] === 'synced'
}
