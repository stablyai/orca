import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  MAX_SWITCH_COMMANDS,
  type ReviewedSwitch
} from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { QueuedMessageCard } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { StructuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'
import type { StructuredSessionTaskStop } from '../tools/tasks/use-structured-session-task-stop'
import { queuedSwitchCommands } from './queued-switch-commands'

export type QueuedSwitchRecovery = {
  owner: string
  sessionId: string
  refresh: () => void
  endForSwitch?: (review: ReviewedSwitch) => Promise<{ cancelled: boolean } | null>
  fence: number
  tasks: StructuredSessionBackgroundTasksView
  stop: Pick<StructuredSessionTaskStop, 'stoppingAll' | 'stoppingTaskIds'>
  fallbackFocus?: () => void
}

async function requestAgentEnd(
  end: NonNullable<QueuedSwitchRecovery['endForSwitch']>,
  review: ReviewedSwitch
): Promise<boolean> {
  try {
    return (await end(review))?.cancelled === true
  } catch {
    return false
  }
}

export function NativeChatQueuedSwitchCommands({
  recovery: { owner, sessionId, fence, tasks, stop, fallbackFocus, endForSwitch, refresh },
  card,
  onDelete
}: {
  recovery: QueuedSwitchRecovery
  card: QueuedMessageCard
  onDelete: () => void
}) {
  const t = useTranslate()
  const [review, setReview] = useState<{ roster: string; force: boolean } | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const stopping = stop.stoppingAll || stop.stoppingTaskIds.size > 0
  const commands = useMemo(() => (stopping ? null : queuedSwitchCommands(tasks)), [stopping, tasks])
  const { messageId, switchBody, switchesTo } = card
  const canEnd = Boolean(
    endForSwitch &&
    tasks.switchGeneration &&
    !tasks.hasLiveSchedule &&
    switchesTo &&
    commands &&
    commands.length <= MAX_SWITCH_COMMANDS
  )
  const bodyFingerprint = useMemo(
    () =>
      canEnd && switchBody ? agentSessionSendBodyFingerprint(sessionId, switchBody) : undefined,
    [canEnd, sessionId, switchBody]
  )
  const roster = useMemo(
    () =>
      commands &&
      JSON.stringify([
        owner,
        fence,
        messageId,
        switchesTo,
        bodyFingerprint,
        tasks.switchGeneration,
        tasks.hasLiveSchedule,
        commands
      ]),
    [
      owner,
      fence,
      messageId,
      switchesTo,
      bodyFingerprint,
      tasks.switchGeneration,
      tasks.hasLiveSchedule,
      commands
    ]
  )
  const force = review?.force === true
  useLayoutEffect(() => {
    if (force) {
      cancelRef.current?.focus({ preventScroll: true })
    }
  }, [force])
  if (review && review.roster !== roster) {
    setReview(null)
  }
  if (!commands || !roster) {
    return null
  }
  const target = switchesTo ? structuredAgentLabel(switchesTo) : ''
  return (
    <Dialog
      open={review !== null}
      onOpenChange={(open) => {
        setReview(open ? { roster, force: false } : null)
        setFailed(false)
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="xs" disabled={pending}>
          {pending
            ? t('components.native-chat.queuedMessages.endingAgent', 'Ending agent…')
            : t('components.native-chat.queuedMessages.reviewCommands', 'Review tasks')}
        </Button>
      </DialogTrigger>
      <DialogContent
        busy={pending}
        size="confirm"
        initialFocus="cancel"
        scrollable
        onCloseAutoFocus={() => {
          queueMicrotask(() => {
            if (document.activeElement === document.body) {
              fallbackFocus?.()
            }
          })
        }}
      >
        <SwitchDialogHeader
          force={force}
          target={target}
          hasLiveSchedule={!!tasks.hasLiveSchedule}
        />
        <ul className="scrollbar-sleek max-h-48 space-y-1 overflow-y-auto rounded-md bg-muted p-2 font-mono text-xs text-foreground">
          {commands.map(({ providerId, label }) => (
            <li key={providerId} className="whitespace-pre-wrap wrap-anywhere">
              {label}
            </li>
          ))}
        </ul>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {t(
              'components.native-chat.queuedMessages.endAgentFailed',
              'Could not confirm the switch. Close this dialog and review the current tasks before trying again.'
            )}
          </p>
        )}
        {force ? (
          <DialogFooter>
            <DialogCancel ref={cancelRef}>
              {t('components.native-chat.queuedMessages.keepWaiting', 'Keep waiting')}
            </DialogCancel>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={pending || failed}
              onClick={async () => {
                if (
                  !bodyFingerprint ||
                  !tasks.switchGeneration ||
                  failed ||
                  !switchesTo ||
                  !endForSwitch ||
                  review?.roster !== roster ||
                  pending
                ) {
                  return
                }
                setPending(true)
                const ended = await requestAgentEnd(endForSwitch, {
                  runtimeFence: fence,
                  sourceGeneration: tasks.switchGeneration,
                  messageId,
                  targetAgent: switchesTo,
                  bodyFingerprint,
                  commands: commands.map(({ providerId, childWorkId, invocation }) => ({
                    providerId,
                    childWorkId,
                    invocation
                  }))
                })
                setPending(false)
                if (ended) {
                  setReview(null)
                } else {
                  setFailed(true)
                  refresh()
                }
              }}
            >
              {pending
                ? t('components.native-chat.queuedMessages.endingAgent', 'Ending agent…')
                : t(
                    'components.native-chat.queuedMessages.endAgentConfirm',
                    'End agent and switch'
                  )}
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter
            start={
              <DialogClose asChild>
                <Button type="button" variant="ghost" size="sm" onClick={onDelete}>
                  {t('components.native-chat.queuedMessages.cancelSend', 'Cancel send')}
                </Button>
              </DialogClose>
            }
          >
            <DialogCancel>
              {t('components.native-chat.queuedMessages.keepWaiting', 'Keep waiting')}
            </DialogCancel>
            {bodyFingerprint && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setReview({ roster, force: true })}
              >
                {t('components.native-chat.queuedMessages.endAgentOption', 'End current agent…')}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

function SwitchDialogHeader({
  force,
  target,
  hasLiveSchedule
}: {
  force: boolean
  target: string
  hasLiveSchedule: boolean
}) {
  const t = useTranslate()
  return (
    <DialogHeader>
      <DialogTitle>
        {force
          ? t(
              'components.native-chat.queuedMessages.endAgentTitle',
              'End the current agent and switch to {{agent}}?',
              { agent: target }
            )
          : t(
              'components.native-chat.queuedMessages.switchBlocked',
              'Waiting for background commands'
            )}
      </DialogTitle>
      <DialogDescription>
        {force
          ? t(
              'components.native-chat.queuedMessages.endAgentWarning',
              'This ends the current agent for this chat, including any work it starts before shutdown. Servers may stop and unsaved work may be lost. Chat history is kept. The queued message may still fail to send.'
            )
          : t(
              'components.native-chat.queuedMessages.switchBlockedHint',
              'This message is waiting for background commands. You can keep waiting or cancel the send without interrupting them.'
            )}
        {hasLiveSchedule && (
          <span className="mt-2 block text-foreground">
            {t(
              'components.native-chat.queuedMessages.scheduleWarning',
              'This agent has scheduled work. Switching agents may cancel it. To keep it, cancel the queued message. You cannot end the agent here while a schedule is active.'
            )}
          </span>
        )}
      </DialogDescription>
    </DialogHeader>
  )
}
