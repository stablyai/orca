// A Slack post's run link, opened in Orca: resolved signed in, then the run view.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cloudBotsCall, cloudBotsFailureCopy } from './cloud-bots-call'
import { openCloudBotPage } from './cloud-bot-page-open'

export async function openCloudBotRunLink(token: string): Promise<void> {
  const result = await cloudBotsCall('resolveRunLink', { token })
  if (result.ok) {
    openCloudBotPage({ botId: result.value.botId, view: 'runs', runId: result.value.runId })
    return
  }
  const { code } = result.error
  toast.error(
    code === 'capability_required'
      ? translate('cloudBots.link.noAccess', 'You don’t have access to this run.')
      : code === 'not_found'
        ? translate('cloudBots.link.invalid', 'This link isn’t valid. It may have been revoked.')
        : cloudBotsFailureCopy(result.error, translate)
  )
}
