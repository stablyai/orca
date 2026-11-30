// @protected-copy: drawn inside the security-surface setup dialog
import type React from 'react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { ConnectorBotSlackState } from '../../../../../shared/connector-bot-slack-contract'
import { BotSlackPostAs } from './BotSlackPostAs'
import { SlackOpenAppButton } from './SlackOpenAppButton'
import { SlackTryItPreview } from './SlackTryItPreview'

export function SlackDoneStep({
  bot,
  slack,
  setupState,
  onClose
}: {
  bot: Bot
  slack: ConnectorBotSlackState | null
  setupState?: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const installed = slack?.state === 'installed' ? slack : null
  return (
    <div className="space-y-4">
      <SlackTryItPreview bot={bot} asker={installed?.installerName} />
      {installed ? <BotSlackPostAs bot={bot} slack={installed} setupState={setupState} /> : null}
      <DialogFooter>
        <SlackOpenAppButton bot={bot} slack={slack} onOpenedInOrca={onClose} />
        <Button autoFocus onClick={onClose}>
          {t('bots.slack.setup.done', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}
