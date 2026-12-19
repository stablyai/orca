import { toast } from 'sonner'
import type { BundledSkillInstallResult } from '../../../../../shared/skills/bundled/bundled-skill-plan'
import {
  bundledSkillOpBackupPaths,
  bundledSkillOpPublished
} from '../../../../../shared/skills/bundled/bundled-skill-backup-refusal'
import { skillBackupDirectory } from '../../../../../shared/skills/bundled/bundled-skill-locations'
import { translate } from '@/i18n/i18n'

function warnAboutEdits(title: string, description: string, host?: string): void {
  toast.warning(host ? `${host} · ${title}` : title, {
    description,
    duration: Number.POSITIVE_INFINITY
  })
}

/**
 * A write that raced the update is kept aside; never let that pass as a silent success. A copy
 * whose backup was refused (it is on another drive) stays where the result says, with the edits.
 */
export function reportPreservedEdits(
  result: BundledSkillInstallResult | null,
  host?: string
): void {
  for (const skill of result?.skills ?? []) {
    for (const op of skill.ops) {
      const keptPath = op.backupRefusal?.path ?? op.strandedPath
      if (keptPath) {
        warnAboutEdits(
          translate(
            'auto.components.skills.skillFreshnessAutoUpdate.strandedTitle',
            "Quibo couldn't back up your edits to {{value0}}",
            { value0: skill.name }
          ),
          translate(
            'auto.components.skills.skillFreshnessAutoUpdate.strandedDescription',
            'Your edits are still in {{value0}}. Copy them somewhere safe before updating again.',
            { value0: keptPath }
          ),
          host
        )
      }
      // Backups that finished still count beside a later refusal.
      const published = bundledSkillOpPublished(op)
      for (const backupPath of bundledSkillOpBackupPaths(op)) {
        warnAboutEdits(
          translate(
            'auto.components.skills.skillFreshnessAutoUpdate.preservedTitle',
            'Your edits to {{value0}} were saved separately',
            { value0: skill.name }
          ),
          published
            ? translate(
                'auto.components.skills.skillFreshnessAutoUpdate.preservedDescription',
                'Quibo updated the skill and saved your edits to {{value0}}.',
                { value0: backupPath }
              )
            : translate(
                'auto.components.skills.skillFreshnessAutoUpdate.preservedBackupOnly',
                'Quibo saved your edits to {{value0}}.',
                { value0: backupPath }
              ),
          host
        )
      }
    }
  }
}

/** A lost or timed-out reply may follow a committed swap, so its backups must not go unmentioned. */
export function reportUncertainOutcome(host: string, homeDirectory: string): void {
  warnAboutEdits(
    translate(
      'auto.components.skills.skillFreshnessAutoUpdate.uncertainTitle',
      "Quibo couldn't confirm the skill update on {{value0}}",
      { value0: host }
    ),
    // A backup refused across drives leaves the edited copy in the skills folder instead.
    translate(
      'auto.components.skills.skillFreshnessAutoUpdate.uncertainDescriptionKept',
      "Quibo may have updated skills on {{value0}} but couldn't confirm the result. If you edited a skill during the update, your copy is in {{value1}} or still in the skills folder.",
      { value0: host, value1: skillBackupDirectory(homeDirectory) }
    )
  )
}
