import type { ConfirmationDialogOptions } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import {
  skillDeleteBlockedLines,
  skillDeletePlacementSummary,
  skillDeleteRetainedSourceLines
} from '@/components/skills/deletion/skill-delete-copy'
import { skillBackupHost } from '@/components/skills/freshness/skill-backup-location'
import { translate } from '@/i18n/i18n'
import { ORCA_CLI_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  SkillDeletePlan,
  SkillDeletePlanEntry,
  SkillDeleteRequest,
  SkillDeleteResult,
  SkillDeleteResultEntry
} from '../../../../../shared/skills/deletion/skill-delete-contract'
import type {
  DiscoveredSkill,
  SkillDiscoveryTarget
} from '../../../../../shared/skills/discovery/skills'

function toSkippedPlanEntry(skill: SkillDeletePlanEntry): SkillDeleteResultEntry {
  return {
    id: skill.id,
    name: skill.name,
    status: 'skipped',
    ...(skill.blocked ? { blocked: skill.blocked } : {}),
    removedPaths: []
  }
}

export function blockedOnlyRemoveResult(plan: SkillDeletePlan): SkillDeleteResult {
  return {
    operationId: plan.operationId,
    skills: plan.skills.map(toSkippedPlanEntry)
  }
}

export function mergeDeleteOutcomeWithBlockedPlan(
  plan: SkillDeletePlan,
  outcome: SkillDeleteResult
): SkillDeleteResult {
  const outcomeIds = new Set(outcome.skills.map((skill) => skill.id))
  const blockedSkills = plan.skills
    .filter((skill) => skill.blocked && !outcomeIds.has(skill.id))
    .map(toSkippedPlanEntry)
  if (blockedSkills.length === 0) {
    return outcome
  }
  return {
    ...outcome,
    skills: [...outcome.skills, ...blockedSkills]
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

export function filterActionableDeleteRequest(
  request: SkillDeleteRequest,
  plan: SkillDeletePlan
): SkillDeleteRequest {
  const actionableIds = new Set(plan.skills.filter((skill) => !skill.blocked).map((s) => s.id))
  return {
    ...request,
    skills: request.skills.filter((skill) => actionableIds.has(skill.id))
  }
}

export function buildBundledSkillRemoveConfirmationOptions(options: {
  title: string
  plan: SkillDeletePlan
  candidateNames: readonly string[]
  runtimeTarget: RuntimeClientTarget
  resolvedTarget: BundledSkillTarget | null
  removeDescription?: string
}): ConfirmationDialogOptions {
  const { title, plan, candidateNames, runtimeTarget, resolvedTarget, removeDescription } = options
  const actionable = plan.skills.filter((skill) => !skill.blocked)
  const backupHost = runtimeTarget.kind === 'environment' ? skillBackupHost(resolvedTarget) : null
  const hostLabel = backupHost?.kind === 'remote' ? backupHost.name : null
  const removesOrcaCli =
    candidateNames.includes(ORCA_CLI_SKILL_NAME) ||
    actionable.some((skill) => skill.name.trim().toLowerCase() === ORCA_CLI_SKILL_NAME)
  const sharedNotice =
    removeDescription ??
    (removesOrcaCli
      ? translate(
          'auto.components.settings.AgentSkillSetupPanel.removeOrcaCliSharedNotice',
          'Removing orca-cli also removes agent instructions for Orca workspaces, terminals, embedded browser, and mobile emulators.'
        )
      : null)
  const paths = [...new Set(actionable.flatMap((skill) => skill.placements.map((p) => p.path)))]
  const description = [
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

  return {
    title: translate(
      'auto.components.settings.AgentSkillSetupPanel.removeConfirmTitle',
      'Remove {{title}}?',
      { title }
    ),
    description,
    confirmLabel: translate('auto.components.settings.AgentSkillSetupPanel.removeLabel', 'Remove'),
    confirmVariant: 'destructive',
    surface: 'security'
  }
}
