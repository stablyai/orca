import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { cn } from '@/lib/class-names'
import { runWithFinally } from '@/lib/run-with-finally'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { QueuedTaskDockContext } from '../tools/tasks/dock/queued-task-dock'
import { focusWorkerDockPaneEditor } from '../tools/tasks/dock/worker-dock-focus-return'
import type { QueuedCommandStop } from './structured-agent-session-sending-queued-cards'

/** "Switches to <agent>", and why a card held by background tasks has not gone yet. */
export function QueuedMessageSwitchBadge({
  agent,
  waitsForBackgroundTasks
}: {
  agent: string
  waitsForBackgroundTasks: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const review = useContext(QueuedTaskDockContext)?.review
  if (waitsForBackgroundTasks && review) {
    return <QueuedMessageTaskReview agent={agent} {...review} />
  }
  return (
    <p
      className={cn(
        'flex items-center gap-1 text-xs text-muted-foreground',
        waitsForBackgroundTasks ? 'pl-4.5' : 'truncate'
      )}
    >
      <SwitchAgentIcon agent={agent} />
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

function SwitchAgentIcon({ agent }: { agent: string }): React.JSX.Element | null {
  return isTuiAgent(agent) ? (
    <span aria-hidden className="inline-flex h-4 shrink-0 items-center">
      <AgentVariantIcon agent={agent} size={12} />
    </span>
  ) : null
}

/** Opens the task list on the tasks holding this card. It stops nothing itself. */
function QueuedMessageTaskReview({
  agent,
  canStop,
  single
}: {
  agent: string
  canStop: boolean
  single: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const toggle = useContext(QueuedTaskDockContext)?.toggle
  const buttonRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const button = buttonRef.current
    return () => {
      if (!button || document.activeElement !== button) {
        return
      }
      const pane = button.closest('[data-native-chat-root]')
      // After the commit: React mutes focus events during it.
      queueMicrotask(() => {
        if (!button.isConnected && document.activeElement === document.body) {
          focusWorkerDockPaneEditor(pane)
        }
      })
    }
  }, [])
  const name = { agent: structuredAgentLabel(agent) }
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-4.5 text-xs">
      {canStop ? null : (
        <p className="flex min-w-0 items-start gap-1 text-muted-foreground">
          <SwitchAgentIcon agent={agent} />
          <span className="min-w-0 break-words">
            {single
              ? t(
                  'components.native-chat.queuedMessages.finishTaskToSend',
                  'Let the task finish to send with {{agent}}',
                  name
                )
              : t(
                  'components.native-chat.queuedMessages.finishTasksToSend',
                  'Let tasks finish to send with {{agent}}',
                  name
                )}
          </span>
        </p>
      )}
      <Button
        ref={buttonRef}
        type="button"
        variant="outline"
        size="xs"
        data-queued-task-review=""
        aria-expanded={false}
        className="h-auto min-h-6 max-w-full shrink items-start py-0.75 text-left whitespace-normal"
        onClick={(event) =>
          toggle?.current?.(event.currentTarget, event.detail === 0 ? 'key' : 'pointer')
        }
      >
        {canStop ? <SwitchAgentIcon agent={agent} /> : null}
        <span className="min-w-0 break-words">
          {canStop
            ? single
              ? t(
                  'components.native-chat.queuedMessages.stopTaskToSend',
                  'Stop task to send with {{agent}}…',
                  name
                )
              : t(
                  'components.native-chat.queuedMessages.stopTasksToSend',
                  'Stop tasks to send with {{agent}}…',
                  name
                )
            : single
              ? t('components.native-chat.queuedMessages.viewTask', 'View task')
              : t('components.native-chat.queuedMessages.viewTasks', 'View tasks')}
        </span>
      </Button>
    </div>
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
  const confirm = useConfirmationDialog()
  const question = useRef<AbortController | null>(null)
  const [pending, setPending] = useState(false)
  useLayoutEffect(() => () => question.current?.abort(), [])
  const agent = structuredAgentLabel(stop.agent)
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
