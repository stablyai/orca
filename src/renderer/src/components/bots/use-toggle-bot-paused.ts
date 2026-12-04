import { useContext } from 'react'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import { openBotSettings } from './bot-settings-open'
import { updateBotReporting } from './bot-update-reporting'

export function useToggleBotPaused(bot: Bot, adjustOverride?: () => void): () => Promise<void> {
  const t = useTranslate()
  const confirm = useContext(ConfirmationDialogContext)
  return async () => {
    const adjust = adjustOverride ?? (() => openBotSettings(bot.id, 'quota-pause'))
    const cause = bot.quotaPauseCause
    if (!bot.paused || !cause || bot.quotaPauseEnabled === false) {
      await updateBotReporting(bot, { paused: !bot.paused })
      return
    }
    if (!confirm) {
      adjust()
      return
    }
    let disable = false
    const resume = await confirm({
      title: t('bots.quotaResume.title', 'Resume {{name}}?', { name: bot.name }),
      description: t(
        'bots.quotaResume.description',
        'Remaining quota fell below {{percent}}% when this bot paused. It may pause again if quota is still below its current threshold.',
        { percent: cause.percent }
      ),
      cancelLabel: t('bots.quotaResume.adjust', 'Adjust threshold…'),
      onCancelClicked: adjust,
      dontAskAgain: {
        label: t('bots.quotaResume.disable', 'Turn off auto-pause'),
        onConfirmed: () => {
          disable = true
        }
      },
      confirmLabel: t('bots.paused.resume', 'Resume')
    })
    if (resume) {
      await updateBotReporting(bot, {
        paused: false,
        resumeQuotaPauseAt: cause.at,
        ...(disable ? { quotaPauseEnabled: false } : {})
      })
    }
  }
}
