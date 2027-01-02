import { translate } from '@/i18n/i18n'
import { SKILL_SHARE_NAME_TAKEN_ERROR } from '#shared/skills/sharing/skill-sharing-contract'

export function operationError(status: string): string {
  return status === 'reconnect-required'
    ? translate(
        'auto.components.skills.SkillShareDialog.reconnect',
        'Reconnect your Orca account before sharing.'
      )
    : translate(
        'auto.components.skills.SkillShareDialog.unconfigured',
        'Connect an Orca Cloud account before sharing.'
      )
}

// Why: IPC wraps the main-process message, so match it as a substring.
export function nameTakenError(cause: unknown, name: string): string | null {
  return String(cause).includes(SKILL_SHARE_NAME_TAKEN_ERROR)
    ? translate(
        'auto.components.skills.SkillShareDialog.nameTaken',
        'The skill name “{{name}}” is already in use. Rename your skill to share it.',
        { name }
      )
    : null
}

export function blockedByTeamError(cause: unknown): string | null {
  return String(cause).includes('Skill sharing is turned off by your team.')
    ? translate('settings.shareSkills.teamDisabled', 'Skill sharing is turned off by your team.')
    : null
}
