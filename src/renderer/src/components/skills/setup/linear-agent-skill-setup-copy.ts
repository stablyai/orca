import type { LocalAgentRuntime } from '../../../lib/skills/runtime/skill-runtime-command'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getLinearAgentSkillSetupToastTitle(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.LinearAgentSkillSetupPrompt.toastMissingSkill',
    'Linear skill is missing'
  )
}

export function getLinearAgentSkillSetupToastDescription(
  remote: boolean,
  agentRuntime: LocalAgentRuntime,
  t: Translate = translate
): string {
  const baseDescription = getLinearAgentSkillSetupToastBaseDescription(t)
  if (remote) {
    return t(
      'auto.components.sidebar.LinearAgentSkillSetupPrompt.toastRemoteDescription',
      '{{value0}} Remote agent environments may need their own setup.',
      { value0: baseDescription }
    )
  }
  if (agentRuntime.runtime === 'wsl') {
    return t(
      'auto.components.sidebar.LinearAgentSkillSetupPrompt.toastWslDescription',
      '{{value0}} This setup runs in the selected WSL agent runtime.',
      { value0: baseDescription }
    )
  }
  return baseDescription
}

function getLinearAgentSkillSetupToastBaseDescription(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.LinearAgentSkillSetupPrompt.toastInstallSkillDescription',
    'Install the Linear skill to enable your agents to read and edit Linear tasks through the Orca CLI.'
  )
}

export function getLinearAgentSkillSetupSuccessDescription(
  remote: boolean,
  runtime: LocalAgentRuntime,
  t: Translate = translate
): string {
  if (remote) {
    return t(
      'auto.components.sidebar.LinearAgentSkillSetupPrompt.successDescriptionRemote',
      'Host agents can now use linked Linear tickets. Remote agent environments may still need their own setup.'
    )
  }
  return runtime.runtime === 'wsl'
    ? t(
        'auto.components.sidebar.LinearAgentSkillSetupPrompt.successDescriptionWsl',
        'WSL agents can now use linked Linear tickets from this workspace.'
      )
    : t(
        'auto.components.sidebar.LinearAgentSkillSetupPrompt.successDescription',
        'Agents can now read and update linked Linear tickets from this workspace.'
      )
}
