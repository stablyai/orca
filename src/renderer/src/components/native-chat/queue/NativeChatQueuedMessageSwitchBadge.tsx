import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { cn } from '@/lib/class-names'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'

/** "Switches to <agent>", and why a card held by background tasks has not gone yet. */
export function QueuedMessageSwitchBadge({
  agent,
  waitsForBackgroundTasks
}: {
  agent: string
  waitsForBackgroundTasks: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p
      className={cn(
        'flex items-center gap-1 text-xs text-muted-foreground',
        waitsForBackgroundTasks ? 'pl-4.5' : 'truncate'
      )}
    >
      {isTuiAgent(agent) ? (
        <span aria-hidden className="inline-flex shrink-0">
          <AgentVariantIcon agent={agent} size={12} />
        </span>
      ) : null}
      <span className={waitsForBackgroundTasks ? 'break-words' : 'truncate'}>
        {t('components.native-chat.queuedMessages.switchesTo', 'Switches to {{agent}}', {
          agent: structuredAgentLabel(agent)
        })}
        {waitsForBackgroundTasks
          ? ` · ${t('components.native-chat.writeNotice.backgroundTasksRunning', 'Background tasks are still running.')}`
          : null}
      </span>
    </p>
  )
}
