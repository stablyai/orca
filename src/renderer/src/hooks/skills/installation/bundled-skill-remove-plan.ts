import {
  skillDeleteBlockedLines,
  skillDeletePlacementSummary,
  skillDeleteRetainedSourceLines
} from '@/components/skills/deletion/skill-delete-copy'
import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type {
  SkillDeletePlan,
  SkillDeleteRequest,
  SkillDeleteResult
} from '../../../../../shared/skills/deletion/skill-delete-contract'
import type {
  DiscoveredSkill,
  SkillDiscoveryTarget
} from '../../../../../shared/skills/discovery/skills'

export function blockedOnlyRemoveResult(plan: SkillDeletePlan): SkillDeleteResult {
  return {
    operationId: plan.operationId,
    skills: plan.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      status: 'skipped' as const,
      ...(skill.blocked ? { blocked: skill.blocked } : {}),
      removedPaths: []
    }))
  }
}

export function buildBundledSkillDeleteRequest(
  skills: readonly DiscoveredSkill[],
  discoveryTarget: SkillDiscoveryTarget | undefined
): SkillDeleteRequest {
  return {
    operationId: createBrowserUuid(),
    ...(discoveryTarget ? { target: discoveryTarget } : {}),
    skills: skills.map((skill) => ({
      id: skill.id,
      directoryPath: skill.directoryPath,
      skillFilePath: skill.skillFilePath,
      name: skill.name,
      updatedAt: skill.updatedAt
    }))
  }
}

export function buildBundledSkillRemoveConfirmationDescription(options: {
  plan: SkillDeletePlan
  hostLabel: string | null
  sharedNotice: string | null
}): string {
  const { plan, hostLabel, sharedNotice } = options
  const actionable = plan.skills.filter((skill) => !skill.blocked)
  const paths = [...new Set(actionable.flatMap((skill) => skill.placements.map((p) => p.path)))]
  return [
    sharedNotice,
    hostLabel
      ? translate('auto.components.skills.SkillDelete.confirmHost', 'On {{host}}.', {
          host: hostLabel
        })
      : null,
    skillDeletePlacementSummary(plan),
    paths.length > 0 ? paths.join('\n') : null,
    ...skillDeleteRetainedSourceLines(plan),
    ...skillDeleteBlockedLines(plan),
    translate(
      'auto.components.settings.AgentSkillSetupPanel.removeReinstallHint',
      'You can install it again from here anytime.'
    )
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n')
}
