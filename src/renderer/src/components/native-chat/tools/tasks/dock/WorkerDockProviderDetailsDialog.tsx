import {
  currentWorkerDockOpener,
  returnWorkerDockFocus,
  workerDockOpenerPane
} from './worker-dock-focus-return'
import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { NativeChatBackgroundTaskRun } from '../NativeChatBackgroundTaskRun'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../../shared/native-chat/native-chat-types'
import { matchesBackgroundTaskProviderId } from '../../../../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import {
  nativeChatCommandDescription,
  nativeChatFullCommand
} from '#shared/native-chat/tools/native-chat-tool-input-text'
import type { WorkerDockRowView } from './WorkerDockRow'
import { WorkerDockCommandBlock } from './WorkerDockCommandBlock'
import { useWorkerDockCommandDetail } from './use-worker-dock-command-detail'

export function WorkerDockProviderDetailsDialog({
  row,
  childViews,
  opener,
  openerPane,
  sessionId,
  target,
  children,
  onClose
}: {
  children?: React.ReactNode
  row: WorkerDockRowView
  childViews?: readonly AgentChildWorkView[]
  opener: HTMLElement
  /** The opener's chat pane, found when it was clicked. */
  openerPane?: Element | null
  sessionId: string
  target: RuntimeClientTarget
  onClose: () => void
}) {
  // The pane as of the click: a dialog shown again after a crew left has a detached opener.
  const [pane] = useState(() => openerPane ?? workerDockOpenerPane(opener))
  // The held row as opened: output lookup and exact text never retarget while the dialog is up.
  const [held] = useState(row)
  const t = useTranslate()
  const [block, setBlock] = useState<NativeChatBackgroundTaskBlock | null>(null)
  const [launchCommand, setLaunchCommand] = useState<string | null>(null)
  const [launchDescription, setLaunchDescription] = useState<string | null>(null)
  const [historyDone, setHistoryDone] = useState(() => Boolean(held.settlement || !held.providerId))
  const command = useWorkerDockCommandDetail(held, sessionId, target)
  const hasTranscript = Boolean(children)
  useEffect(() => {
    if (hasTranscript) {
      return
    }
    let cancelled = false
    void (async () => {
      const providerId = held.providerId
      if (held.settlement || !providerId) {
        return
      }
      let found: NativeChatBackgroundTaskBlock | undefined
      let cursor: AgentJournalCursor | undefined
      for (let page = 0; page < 20; page++) {
        const result = await callRuntimeRpc(target, 'agentSession.history', {
          sessionId,
          direction: cursor ? 'before' : 'tail',
          ...(cursor ? { cursor } : {}),
          limit: 50
        })
        if (cancelled || !result.ok) {
          return
        }
        const newestFirst = result.page.items.toReversed()
        // An older run can reuse the task id, so the newest block wins.
        found =
          found ??
          newestFirst
            .flatMap(({ body }) => (body.kind === 'message' ? body.blocks : []))
            .find(
              (candidate): candidate is NativeChatBackgroundTaskBlock =>
                candidate.type === 'background-task' &&
                matchesBackgroundTaskProviderId(candidate.taskId, providerId)
            )
        if (found) {
          setBlock(found)
          const launchCallId = found.parentToolUseId
          if (held.kind !== 'command' || !launchCallId) {
            return
          }
          for (const { body } of newestFirst) {
            if (body.kind === 'tool-call' && body.callId === launchCallId) {
              setLaunchCommand(nativeChatFullCommand(body.input))
              setLaunchDescription(nativeChatCommandDescription(body.input))
              return
            }
          }
        }
        if (!result.page.hasOlder || !result.page.window.oldest) {
          return
        }
        cursor = result.page.window.oldest
      }
    })()
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setHistoryDone(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [held, sessionId, target, hasTranscript])
  const isCommand = held.kind === 'command'
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent
        scrollable
        density={isCommand ? 'compact' : undefined}
        showCloseButton={isCommand ? true : undefined}
        {...(isCommand ? { 'aria-describedby': undefined } : {})}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnWorkerDockFocus(currentWorkerDockOpener(opener, pane, held.id), pane)
        }}
      >
        {isCommand ? null : (
          <DialogHeader>
            <DialogTitle>{row.name}</DialogTitle>
            <DialogDescription>{row.title}</DialogDescription>
          </DialogHeader>
        )}
        {isCommand ? (
          <WorkerDockCommandBlock
            held={held}
            childViews={childViews}
            block={block}
            launchCommand={launchCommand}
            launchDescription={launchDescription}
            historyLoading={!historyDone}
            command={command}
          />
        ) : null}
        {children ??
          (isCommand ? null : block ? (
            <NativeChatBackgroundTaskRun block={block} showsCommand countsTime={false} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {row.reason ??
                (row.kind === 'agent'
                  ? t(
                      'components.native-chat.workerDock.subagentResultUnavailable',
                      'Subagent result unavailable'
                    )
                  : row.kind !== 'worker'
                    ? t('components.native-chat.workerDock.commandOutputPending', 'No output yet.')
                    : t(
                        'components.native-chat.workerDock.resultUnavailable',
                        'Worker result unavailable'
                      ))}
            </p>
          ))}
      </DialogContent>
    </Dialog>
  )
}
