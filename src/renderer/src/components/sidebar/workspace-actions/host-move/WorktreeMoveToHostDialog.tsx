import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { chatMoveTargetName, runChatMove } from '../../../native-chat/pane/move/chat-move-actions'
import type { WorktreeHostMoveRequest } from './WorktreeMoveToHostMenuItem'
import { runWorkspaceMove } from './workspace-move-actions'
import { WorkspaceMoveSummary } from './WorkspaceMoveSummary'

/** Says what a move carries and what it leaves before anything moves; progress and the result
 *  go to a toast so the dialog never blocks on a move that takes minutes. */
export function WorktreeMoveToHostDialog({
  request,
  onClose
}: {
  request: WorktreeHostMoveRequest | null
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [shown, setShown] = useState(request)
  if (request && request !== shown) {
    setShown(request)
  }
  if (!shown) {
    return null
  }
  const name = chatMoveTargetName(shown.target, t)
  const chat = shown.chat
  if (!chat) {
    const busy = shown.chats.some((candidate) => candidate.busy)
    const confirmWorkspace = (): void => {
      const { worktreeId, from, target } = shown
      onClose()
      void runWorkspaceMove({ worktreeId, from, target, force: busy, t })
    }
    return (
      <Dialog open={request !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('components.sidebar.hostMove.confirmTitle', 'Move to {{name}}?', { name })}
            </DialogTitle>
            <DialogDescription>
              {t(
                'components.sidebar.hostMove.workspaceDescription',
                'This workspace moves to {{name}}. {{name}} is checked first; if it cannot take the workspace, nothing moves.',
                { name }
              )}
            </DialogDescription>
          </DialogHeader>
          <WorkspaceMoveSummary isFolder={shown.isFolder} chats={shown.chats.length} busy={busy} />
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="button" autoFocus onClick={confirmWorkspace}>
              {t('components.sidebar.hostMove.confirm', 'Move')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
  const confirm = (): void => {
    const { worktreeId, from, target } = shown
    onClose()
    // A move at a turn boundary or not: a running agent stops here and resumes there.
    void runChatMove({ source: chat.source, from, target, force: chat.busy, t }).then((moved) => {
      if (moved && chat.source.kind === 'chat') {
        closeChatTab(worktreeId, chat.source.sessionId)
      }
    })
  }
  return (
    <Dialog open={request !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('components.sidebar.hostMove.confirmTitle', 'Move to {{name}}?', { name })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.sidebar.hostMove.confirmDescription',
              '“{{chat}}” and its workspace move to {{name}}.',
              { chat: chat.label, name }
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <section className="flex flex-col gap-1">
            <h3 className="font-medium">{t('components.sidebar.hostMove.moves', 'Moves')}</h3>
            <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
              <li>
                {t(
                  'components.sidebar.hostMove.movesWorktree',
                  'The branch, its commits and uncommitted files, rebuilt in a new worktree there'
                )}
              </li>
              <li>
                {t(
                  'components.sidebar.hostMove.movesChat',
                  'The chat with its full history, resumed there'
                )}
              </li>
              <li>
                {chat.busy
                  ? t(
                      'components.sidebar.hostMove.movesBusy',
                      'The agent is in a turn: it stops now and resumes there from where it stopped'
                    )
                  : t(
                      'components.sidebar.hostMove.movesIdle',
                      'The agent stops here and resumes there'
                    )}
              </li>
            </ul>
          </section>
          <section className="flex flex-col gap-1">
            <h3 className="font-medium">{t('components.sidebar.hostMove.stays', 'Stays here')}</h3>
            <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
              <li>
                {t(
                  'components.sidebar.hostMove.staysWorkspace',
                  'This workspace and its files; delete it once you no longer need it'
                )}
              </li>
              <li>
                {t(
                  'components.sidebar.hostMove.staysTabs',
                  'Other terminals, editors and browser tabs; the chat’s own tab closes'
                )}
              </li>
            </ul>
          </section>
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="button" autoFocus onClick={confirm}>
            {t('components.sidebar.hostMove.confirm', 'Move')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The moved chat's tab here; the host closes it on every client too, this one just sooner. */
function closeChatTab(worktreeId: string, sessionId: string): void {
  const tab = useAppStore
    .getState()
    .unifiedTabsByWorktree[worktreeId]?.find(
      (candidate) => candidate.contentType === 'agent-session' && candidate.entityId === sessionId
    )
  if (tab) {
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId, tabId: tab.id }
    })
  }
}
