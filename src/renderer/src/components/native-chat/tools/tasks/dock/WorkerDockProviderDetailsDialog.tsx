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
import type { AgentSessionHistoryResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../../shared/native-chat/native-chat-types'
import { matchesBackgroundTaskProviderId } from '../../../../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { WorkerDockRowView } from './WorkerDockRow'
import { WorkerDockCommandBlock } from './WorkerDockCommandBlock'
import { useWorkerDockCommandDetail } from './use-worker-dock-command-detail'
import { backgroundTaskCommandFromJournal } from './worker-dock-background-command-from-journal'

export function WorkerDockProviderDetailsDialog({
  row,
  opener,
  openerPane,
  sessionId,
  target,
  onClose
}: {
  row: WorkerDockRowView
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
  const [journalItems, setJournalItems] = useState<readonly AgentJournalRenderItem[]>([])
  const command = useWorkerDockCommandDetail(held, sessionId, target)
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const providerId = held.providerId
      if (held.settlement || !providerId) {
        return
      }
      // A command row without a structured detail read keeps scanning until the launching tool
      // call surfaces too; every other row stops at its task block, as before.
      const wantCommand = held.kind === 'command'
      let found: NativeChatBackgroundTaskBlock | null = null
      const items: AgentJournalRenderItem[] = []
      let cursor: AgentJournalCursor | undefined
      for (let page = 0; page < 20; page++) {
        const result = await callRuntimeRpc<AgentSessionHistoryResult>(
          target,
          'agentSession.history',
          {
            sessionId,
            direction: cursor ? 'before' : 'tail',
            ...(cursor ? { cursor } : {}),
            limit: 50
          }
        )
        if (cancelled || !result.ok) {
          return
        }
        items.push(...result.page.items)
        setJournalItems([...items])
        for (const item of result.page.items.toReversed()) {
          if (item.body.kind !== 'message') {
            continue
          }
          const foundBlock = item.body.blocks.find(
            (candidate): candidate is NativeChatBackgroundTaskBlock =>
              candidate.type === 'background-task' &&
              matchesBackgroundTaskProviderId(candidate.taskId, providerId)
          )
          if (foundBlock) {
            found = foundBlock
            break
          }
        }
        if (found && (!wantCommand || backgroundTaskCommandFromJournal(found, items) !== null)) {
          break
        }
        if (!result.page.hasOlder || !result.page.window.oldest) {
          break
        }
        cursor = result.page.window.oldest
      }
      if (!cancelled && found) {
        setBlock(found)
      }
    })().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [held, sessionId, target])
  const isCommand = held.kind === 'command'
  // When the read has no exact command (providers without a structured session store), the
  // launching tool call in history supplies the command for display; Copy stays exact-read only.
  const commandText =
    command.exact ??
    (isCommand && block ? backgroundTaskCommandFromJournal(block, journalItems) : null)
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
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnWorkerDockFocus(currentWorkerDockOpener(opener, pane, held.id), pane)
        }}
      >
        <DialogHeader>
          <DialogTitle>{row.name}</DialogTitle>
          {isCommand ? null : <DialogDescription>{row.title}</DialogDescription>}
        </DialogHeader>
        {isCommand ? (
          <WorkerDockCommandBlock
            text={commandText ?? row.title}
            exact={command.exact !== null}
            onCopy={command.copy}
          />
        ) : null}
        {block ? (
          <NativeChatBackgroundTaskRun block={block} showsCommand={!isCommand} />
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
