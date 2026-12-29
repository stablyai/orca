import type {
  BundledSkillInstallResult,
  BundledSkillPlan
} from '../../../../../shared/skills/bundled/bundled-skill-plan'
import {
  bundledSkillLocation,
  type BundledSkillLocation
} from '../../../../../shared/skills/bundled/bundled-skill-locations'
import {
  bundledSkillInstallAgents,
  bundledSkillOpLeftovers,
  summarizeBundledSkillPlan
} from '../../../../../shared/skills/bundled/bundled-skill-summary'
import { agentNames, replaceBackupText } from './skill-plan-op-copy'
import {
  skillBackupLocation,
  type SkillBackupHost,
  type SkillBackupLocation
} from './skill-backup-location'
import type { ConfirmationDialogOptions } from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type BundledSkillSetupChanges = {
  agents: string[]
  alreadyInstalled: boolean
  updates: boolean
  replaced: boolean
  notUpdated: BundledSkillLocation[]
}

/** Results count only operations that actually finished on the planned machine. */
export function bundledSkillSetupChanges(
  plan: BundledSkillPlan,
  result?: BundledSkillInstallResult
): BundledSkillSetupChanges {
  const entries = plan.skills.map((entry) => ({
    ...entry,
    ops: entry.ops.filter((op) => {
      if (!result) {
        return true
      }
      const outcome = result.skills.find((skill) => skill.name === entry.name)
      return (
        outcome?.status === 'ran' &&
        outcome.ops.some(
          (done) => done.path === op.path && done.kind === op.kind && done.status === 'done'
        )
      )
    })
  }))
  return {
    agents: bundledSkillInstallAgents(entries),
    alreadyInstalled: plan.skills.some((entry) =>
      entry.ops.some((op) => op.agents.length > 0 && op.observed.kind !== 'absent')
    ),
    replaced: entries.some((entry) => entry.ops.some((op) => op.kind === 'replace')),
    notUpdated: entries.flatMap((entry) =>
      entry.ops
        .filter((op) => op.kind === 'leave')
        .map((op) => bundledSkillLocation(op, plan.homeDirectory))
    ),
    updates: entries.some((entry) =>
      entry.ops.some(
        (op) =>
          ['update', 'replace', 'restore'].includes(op.kind) ||
          // Only for a plan's button: moving a leftover updates nothing, so a result can't say so.
          (!result && bundledSkillOpLeftovers(op).length > 0)
      )
    )
  }
}

export function bundledSkillSetupActionLabel(
  changes: BundledSkillSetupChanges,
  t: Translate = translate
): string {
  if (changes.updates) {
    return t('auto.components.settings.AgentSkillSetupPanel.updateLabel', 'Update')
  }
  if (!changes.alreadyInstalled) {
    return t('auto.components.settings.AgentSkillSetupPanel.installLabel', 'Install')
  }
  if (changes.agents.length > 1) {
    return t(
      'auto.components.settings.bundledSkillSetupCopy.installForMore',
      'Install for {{value0}} more agents',
      { value0: changes.agents.length }
    )
  }
  const name = agentNames(changes.agents)
  return name
    ? t(
        'auto.components.settings.bundledSkillSetupCopy.installForAgent',
        'Install for {{value0}}',
        { value0: name }
      )
    : t('auto.components.settings.AgentSkillSetupPanel.installLabel', 'Install')
}

export function bundledSkillSetupResultHeadline(
  changes: BundledSkillSetupChanges,
  t: Translate = translate
): string {
  const installed =
    changes.agents.length > 1
      ? changes.alreadyInstalled
        ? t(
            'auto.components.settings.bundledSkillSetupCopy.installedForMore',
            'Installed for {{value0}} more agents',
            { value0: changes.agents.length }
          )
        : t(
            'auto.components.settings.bundledSkillSetupCopy.installedForAgents',
            'Installed for {{value0}} agents',
            { value0: changes.agents.length }
          )
      : changes.agents.length === 1
        ? t(
            'auto.components.settings.bundledSkillSetupCopy.installedForAgent',
            'Installed for {{value0}}',
            { value0: agentNames(changes.agents) }
          )
        : null
  const updated = changes.replaced
    ? t(
        'auto.components.settings.bundledSkillSetupCopy.replacedWithBackup',
        'Replaced · Your copy was saved as a backup'
      )
    : t('auto.components.skills.skillPlanOpCopy.updated', 'Updated')
  return changes.updates
    ? installed
      ? `${updated} · ${installed}`
      : updated
    : (installed ?? t('auto.components.skills.skillPlanOpCopy.installed', 'Installed'))
}

/** A leftover copy and where the next run moves it; paths only, so it needs no translation. */
export function leftoverMoveText(path: string, backup: SkillBackupLocation): string {
  const { folder, host } = backup
  return `${path} → ${host.kind === 'remote' ? `${host.name}: ${folder}` : folder}`
}

/** Asked before a run moves copies: each one and where to; null when the plan moves none. */
export function bundledSkillMoveConfirmation(
  plan: BundledSkillPlan,
  host: SkillBackupHost,
  t: Translate = translate
): ConfirmationDialogOptions | null {
  const backup = skillBackupLocation(plan.homeDirectory, host)
  const moves = plan.skills.flatMap((entry) =>
    entry.ops
      .filter((op) => op.kind === 'replace')
      .map((op) => {
        const location = bundledSkillLocation(op, plan.homeDirectory)
        return `${location.displayPath}\n${replaceBackupText(location.observedKind, backup, t)}`
      })
  )
  const leftovers = summarizeBundledSkillPlan(plan).skills.flatMap((skill) => skill.leftovers)
  if (leftovers.length > 0) {
    return {
      title: t('auto.components.skills.SkillFreshnessUpdateDialog.title', 'Update skills'),
      description: [
        t(
          'auto.components.skills.SkillFreshnessUpdateDialog.repair',
          'An earlier update was interrupted. Update to repair it.'
        ),
        ...moves,
        ...leftovers.map((path) => leftoverMoveText(path, backup))
      ].join('\n\n'),
      descriptionClassName: 'wrap-anywhere',
      confirmLabel: t('auto.components.settings.AgentSkillSetupPanel.updateLabel', 'Update'),
      ignoresOpeningGesture: true
    }
  }
  if (moves.length === 0) {
    return null
  }
  return {
    title: t(
      'auto.components.settings.AgentSkillSetupPanel.replaceWithOrcaCopy',
      'Replace with Orca’s'
    ),
    description: moves.join('\n\n'),
    descriptionClassName: 'wrap-anywhere',
    confirmLabel: t('auto.components.skills.skillPlanOpCopy.replace', 'Replace'),
    ignoresOpeningGesture: true
  }
}

/** Settings can't see what Replace will move, so it says "copy" rather than "folder". */
export function bundledSkillReplaceMovesCopyHint(
  backup: SkillBackupLocation | undefined,
  t: Translate = translate
): string {
  if (!backup) {
    return t(
      'auto.components.settings.bundledSkillSetupCopy.replaceMovesCopyToBackup',
      'Replacing moves the current copy, including any extra files, to a backup.'
    )
  }
  return backup.host.kind === 'remote'
    ? t(
        'auto.components.settings.bundledSkillSetupCopy.replaceMovesCopyToFolderOnHost',
        'Replacing moves the current copy, including any extra files, to {{folder}} on {{host}}.',
        { folder: backup.folder, host: backup.host.name }
      )
    : t(
        'auto.components.settings.bundledSkillSetupCopy.replaceMovesCopyToFolder',
        'Replacing moves the current copy, including any extra files, to {{folder}}.',
        { folder: backup.folder }
      )
}
