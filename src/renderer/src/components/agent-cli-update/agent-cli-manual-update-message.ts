import type { Translate } from '@/i18n/use-translate'
import type { AgentCliManualUpdate } from '#shared/agent-launch/installation/agent-cli-update'

export function agentCliManualUpdateMessage(
  manual: Extract<AgentCliManualUpdate, { message: string }>,
  t: Translate
): string {
  return manual.messageCode === 'gajaeCodeOriginalInstall'
    ? t(
        'agentCliUpdate.updateGajaeCodeAtOriginalInstall',
        'Update Gajae Code using the package manager and location that installed it.'
      )
    : manual.message
}
