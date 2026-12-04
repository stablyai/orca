import { useContext } from 'react'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import { openBotSettings } from './bot-settings-open'
import { updateBotReporting } from './bot-update-reporting'

export function useToggleBotPaused(
  bot: Bot,
  saveOverride?: (updates: BotUpdateParams['updates']) => Promise<Bot | null>,
  adjustOverride?: () => void
): () => Promise<void> {
  const t = useTranslate()
  const confirm = useContext(ConfirmationDialogContext)
  return async () => {
    const save =
      saveOverride ?? ((updates: BotUpdateParams['updates']) => updateBotReporting(bot, updates))
    const adjust = adjustOverride ?? (() => openBotSettings(bot.id, 'quota-pause'))
    const cause = bot.quotaPauseCause
    if (!bot.paused || !cause || bot.quotaPauseEnabled === false) {
      await save({ paused: !bot.paused })
      return
    }
    if (!confirm) {
      adjust()
      return
    }
    const abort = new AbortController()
    let disable = false
    let edit = false
    const resume = await confirm({
      title: t('bots.quotaResume.title', 'Resume {{name}}?', { name: bot.name }),
      description: t(
        'bots.quotaResume.description',
        'Remaining quota fell below {{percent}}% when this bot paused. It may pause again if quota is still below its current threshold.',
        { percent: cause.percent }
      ),
      details: (
        <Button
          variant="link"
          size="sm"
          onClick={() => {
            edit = true
            abort.abort()
          }}
        >
          {t('bots.quotaResume.adjust', 'Adjust threshold…')}
        </Button>
      ),
      dontAskAgain: {
        label: t('bots.quotaResume.disable', 'Turn off automatic quota pauses for this bot'),
        onConfirmed: () => {
          disable = true
        }
      },
      confirmLabel: t('bots.paused.resume', 'Resume'),
      signal: abort.signal
    })
    if (edit) {
      adjust()
    } else if (resume) {
      await save({
        paused: false,
        resumeQuotaPauseAt: cause.at,
        ...(disable ? { quotaPauseEnabled: false } : {})
      })
    }
  }
}
