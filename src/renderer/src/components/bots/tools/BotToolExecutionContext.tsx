// @protected-copy scope=file
import { useTranslate } from '@/i18n/use-translate'
import type { BotToolContext } from '../../../../../shared/bot-tools'
import { botAgentLabel } from '../core/bot-presentation'

/** Which agent runs the tool, on which computer, in which folder. */
export function BotToolExecutionContext({
  context,
  host
}: {
  context: BotToolContext
  host: string | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs text-muted-foreground">
      {host
        ? t('settings.bots.tools.details.executionContextOnHost', '{{agent}} · {{host}}', {
            agent: botAgentLabel(context.agent),
            host
          })
        : t('settings.bots.tools.details.executionContext', '{{agent}} · This computer', {
            agent: botAgentLabel(context.agent)
          })}
      <br />
      {t('settings.bots.tools.details.workingFolder', 'Working folder:')}{' '}
      <span className="break-all font-mono">{context.folder}</span>
    </p>
  )
}
