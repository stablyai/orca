import type { useTranslate } from '@/i18n/use-translate'
import { chatAsksNoApprovals } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { BOT_ACCESS_COPY } from '../../../../../../shared/bots/bot-access-copy'

export function nativeChatApprovalWarning(
  agent: string | undefined,
  t: ReturnType<typeof useTranslate>
): string | null {
  if (!agent || !chatAsksNoApprovals(agent)) {
    return null
  }
  if (agent === 'aug') {
    return t('bots.access.confirmMaySkipApprovals', BOT_ACCESS_COPY.confirmMaySkipApprovals)
  }
  const warning = t('bots.access.confirmNoApprovals', BOT_ACCESS_COPY.confirmNoApprovals)
  return agent === 'unharnessed'
    ? [t('bots.access.confirmComputer', BOT_ACCESS_COPY.confirmComputer), warning].join(' · ')
    : warning
}
