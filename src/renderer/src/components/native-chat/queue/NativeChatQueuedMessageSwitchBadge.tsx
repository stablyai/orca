import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { cn } from '@/lib/class-names'
import { runWithFinally } from '@/lib/run-with-finally'
import type { QueuedCommandStop } from './structured-agent-session-sending-queued-cards'

/** "Switches to <agent>", and why a card held by background tasks has not gone yet. */
export function QueuedMessageSwitchBadge({
  agent,
  executionHostId,
  waitsForBackgroundTasks
}: {
  agent: string
  executionHostId?: string
  waitsForBackgroundTasks: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const agentsVersion = useHostStructuredAgentsVersion()
  const agentLabel = recomputeOn([agentsVersion], () =>
    structuredAgentLabel(agent, executionHostId)
  )
  return (
    <p
      className={cn(
        'flex items-center gap-1 text-xs text-muted-foreground',
        waitsForBackgroundTasks ? 'pl-4.5' : 'truncate'
      )}
    >
      <span aria-hidden className="inline-flex shrink-0">
        <AgentVariantIcon agent={agent} executionHostId={executionHostId} size={12} />
      </span>
      <span className={waitsForBackgroundTasks ? 'break-words' : 'truncate'}>
        {t('components.native-chat.queuedMessages.switchesTo', 'Switches to {{agent}}', {
          agent: agentLabel
        })}
        {waitsForBackgroundTasks
          ? ` · ${t('components.native-chat.writeNotice.backgroundTasksRunning', 'Background tasks are still running.')}`
          : null}
      </span>
    </p>
  )
}

/** Asks this chat's commands to stop. Keyed by the consent, so a changed or lost offer withdraws the question. */
export function QueuedMessageStopCommands({
  stop,
  refocusAfter
}: {
  stop: QueuedCommandStop
  refocusAfter: (action: Promise<unknown>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const agentsVersion = useHostStructuredAgentsVersion()
  const confirm = useConfirmationDialog()
  const question = useRef<AbortController | null>(null)
  const [pending, setPending] = useState(false)
  useLayoutEffect(() => () => question.current?.abort(), [])
  const agent = recomputeOn([agentsVersion], () =>
    structuredAgentLabel(stop.agent, stop.executionHostId)
  )
  const ask = async (): Promise<void> => {
    if (question.current) {
      return
    }
    question.current = new AbortController()
    const { signal } = question.current
    const confirmed = await confirm({
      title: t(
        'components.native-chat.queuedMessages.stopCommandsTitle',
        'Stop all {{from}} background commands so this chat can switch harness to {{agent}}?',
        { from: structuredAgentLabel('codex'), agent }
      ),
      description: t(
        'components.native-chat.queuedMessages.stopCommandsWarning',
        "This includes every command running when Codex handles the request, even ones started after you confirm. Dev servers may stop and won't restart on their own. Your message stays queued."
      ),
      confirmLabel: t(
        'components.native-chat.queuedMessages.stopCommandsConfirm',
        'Stop all commands'
      ),
      initialFocus: 'cancel',
      ignoresOpeningGesture: 'buttons',
      signal
    })
    question.current = null
    if (confirmed && !signal.aborted) {
      setPending(true)
      refocusAfter(runWithFinally(stop.request, () => setPending(false)))
    }
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className="mt-1 ml-4.5 h-auto min-h-6 shrink text-left whitespace-normal"
      disabled={pending}
      onClick={() => void ask()}
    >
      {t(
        'components.native-chat.queuedMessages.stopCommands',
        'Stop all commands to switch harness to {{agent}}',
        { agent }
      )}
    </Button>
  )
}
