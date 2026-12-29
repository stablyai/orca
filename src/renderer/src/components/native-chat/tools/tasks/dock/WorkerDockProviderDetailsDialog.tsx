import {
  currentWorkerDockOpener,
  returnWorkerDockFocus,
  workerDockOpenerPane
} from './worker-dock-focus-return'
import { useCallback, useEffect, useState } from 'react'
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
import {
  canReplaceBackgroundTaskState,
  matchesBackgroundTaskProviderId
} from '../../../../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { extractHistoryCommand, type HistoryCommand } from './worker-dock-command-dialog'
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
  onClose
}: {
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
  const [historyCmd, setHistoryCmd] = useState<HistoryCommand | null>(null)
  const [initialHistoryDone, setInitialHistoryDone] = useState(() =>
    Boolean(held.settlement || !held.providerId)
  )
  const command = useWorkerDockCommandDetail(held, sessionId, target)
  const scanHistory = useCallback(
    async (maxPages: number, findLaunch: boolean, isCancelled: () => boolean) => {
      const providerId = held.providerId
      if (held.settlement || !providerId) {
        return
      }
      let found: NativeChatBackgroundTaskBlock | undefined
      let cursor: AgentJournalCursor | undefined
      for (let page = 0; page < maxPages; page++) {
        const result = await callRuntimeRpc(target, 'agentSession.history', {
          sessionId,
          direction: cursor ? 'before' : 'tail',
          ...(cursor ? { cursor } : {}),
          limit: 50
        })
        if (isCancelled() || !result.ok) {
          return
        }
        const newestFirst = result.page.items.toReversed()
        // An older run can reuse the task id, so the newest block wins.
        if (!found) {
          found = newestFirst
            .flatMap(({ body }) => (body.kind === 'message' ? body.blocks : []))
            .find(
              (candidate): candidate is NativeChatBackgroundTaskBlock =>
                candidate.type === 'background-task' &&
                matchesBackgroundTaskProviderId(candidate.taskId, providerId)
            )
          if (found) {
            const matched = found
            setBlock((cur) =>
              !cur || canReplaceBackgroundTaskState(cur.state, matched.state) ? matched : cur
            )
          }
        }
        if (found) {
          const launchCallId = found.parentToolUseId
          if (!findLaunch || !launchCallId) {
            return
          }
          for (const item of newestFirst) {
            if (item.body.kind === 'tool-call' && item.body.callId === launchCallId) {
              const next = extractHistoryCommand(item)
              setHistoryCmd((cur) =>
                cur
                  ? {
                      text: cur.text ?? next.text,
                      copyable: cur.text !== null ? cur.copyable : next.copyable,
                      description: cur.description ?? next.description
                    }
                  : next
              )
              return
            }
          }
        }
        if (!result.page.hasOlder || !result.page.window.oldest) {
          return
        }
        cursor = result.page.window.oldest
      }
    },
    [held, sessionId, target]
  )
  useEffect(() => {
    let cancelled = false
    void scanHistory(20, held.kind === 'command', () => cancelled)
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setInitialHistoryDone(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [held.kind, scanHistory])
  const scanSettled = useCallback(
    (skipLaunch: boolean, isCancelled: () => boolean) => scanHistory(3, !skipLaunch, isCancelled),
    [scanHistory]
  )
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
        size="list"
        showCloseButton
        scrollable
        {...(isCommand
          ? { 'aria-describedby': undefined, className: '@container/cmd-dialog' }
          : {})}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnWorkerDockFocus(currentWorkerDockOpener(opener, pane, held.id), pane)
        }}
      >
        {isCommand ? (
          <WorkerDockCommandBlock
            held={held}
            childViews={childViews}
            block={block}
            historyCmd={historyCmd}
            initialHistoryDone={initialHistoryDone}
            command={command}
            onScanSettled={scanSettled}
          />
        ) : null}
        {isCommand ? null : (
          <DialogHeader>
            <DialogTitle>{row.name}</DialogTitle>
            <DialogDescription>{row.title}</DialogDescription>
          </DialogHeader>
        )}
        {isCommand ? null : block ? (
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
        )}
      </DialogContent>
    </Dialog>
  )
}
