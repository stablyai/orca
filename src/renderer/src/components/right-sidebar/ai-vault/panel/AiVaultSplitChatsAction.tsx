import { useMemo, useState, useSyncExternalStore } from 'react'
import { LayoutPanelLeft } from 'lucide-react'
import { toast } from 'sonner'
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
import { translate } from '@/i18n/i18n'
import { resumeAiVaultSessionInNewWorkspace } from '../session-actions/ai-vault-session-resume-in-new-workspace'
import { useAiVaultResumeInNewWorkspace } from '../session-actions/use-ai-vault-resume-in-new-workspace'
import { aiVaultSessionDisplayTitleNow } from '../session-list/use-ai-vault-session-display-title'
import type { AiVaultResumeInChatEligibility } from '../session-actions/ai-vault-session-resume-in-chat'
import type { AiVaultOriginalPaneTarget } from '../session-actions/ai-vault-original-pane'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSessionWorktreeInfo } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

type SplitCandidate = { session: AiVaultSession; sourceWorkspaceId: string }

// In-flight state lives outside the component so an unmount during search can never start a second batch.
let splitRunActive = false
const splitRunListeners = new Set<() => void>()
function setSplitRunActive(next: boolean): void {
  splitRunActive = next
  for (const listener of splitRunListeners) {
    listener()
  }
}
function subscribeSplitRunActive(listener: () => void): () => void {
  splitRunListeners.add(listener)
  return () => {
    splitRunListeners.delete(listener)
  }
}
function readSplitRunActive(): boolean {
  return splitRunActive
}

/** Run a batch one chat at a time; the in-flight flag rejects a second batch even if the component remounts. */
async function runSplitChats(
  candidates: readonly SplitCandidate[],
  getOriginalPaneTarget: (session: AiVaultSession) => AiVaultOriginalPaneTarget | null
): Promise<void> {
  setSplitRunActive(true)
  const toastId = toast.loading(
    translate(
      'auto.components.right.sidebar.AiVaultPanel.splitChatsProgress',
      'Opening chats in their own workspaces: {{done}} of {{total}}',
      { done: 0, total: candidates.length }
    )
  )
  let opened = 0
  try {
    for (const [index, candidate] of candidates.entries()) {
      const settlement = await resumeAiVaultSessionInNewWorkspace(
        candidate.session,
        candidate.sourceWorkspaceId,
        aiVaultSessionDisplayTitleNow(candidate.session, getOriginalPaneTarget(candidate.session))
      )
      if (settlement?.kind === 'structured') {
        opened += 1
      }
      toast.loading(
        translate(
          'auto.components.right.sidebar.AiVaultPanel.splitChatsProgress',
          'Opening chats in their own workspaces: {{done}} of {{total}}',
          { done: index + 1, total: candidates.length }
        ),
        { id: toastId }
      )
    }
    const skipped = candidates.length - opened
    toast.success(
      skipped === 0
        ? translate(
            'auto.components.right.sidebar.AiVaultPanel.splitChatsDone',
            'Chats moved to their own workspaces: {{count}}',
            { count: opened }
          )
        : translate(
            'auto.components.right.sidebar.AiVaultPanel.splitChatsDoneWithSkipped',
            'Chats moved to their own workspaces: {{count}}. Could not resume: {{skipped}}',
            { count: opened, skipped }
          ),
      { id: toastId }
    )
  } finally {
    setSplitRunActive(false)
  }
}

/** Give every listed chat that can resume its own workspace, one at a time so agents start sequentially. */
export function AiVaultSplitChatsAction({
  sessions,
  getSessionResumeInChat,
  getSessionWorktreeInfo,
  getOriginalPaneTarget,
  hidden
}: {
  sessions: readonly AiVaultSession[]
  getSessionResumeInChat: (session: AiVaultSession) => AiVaultResumeInChatEligibility
  getSessionWorktreeInfo: (session: AiVaultSession) => AiVaultSessionWorktreeInfo | null
  getOriginalPaneTarget: (session: AiVaultSession) => AiVaultOriginalPaneTarget | null
  hidden: boolean
}) {
  const t = useTranslate()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const running = useSyncExternalStore(subscribeSplitRunActive, readSplitRunActive, () => false)
  const { canResume } = useAiVaultResumeInNewWorkspace()
  const candidates = useMemo(() => {
    const result: SplitCandidate[] = []
    for (const session of sessions) {
      const eligibility = getSessionResumeInChat(session)
      if (!eligibility.available) {
        continue
      }
      const worktreeId = getSessionWorktreeInfo(session)?.worktreeId
      // Never use the active-workspace fallback as the chat's project.
      if (!worktreeId || worktreeId !== eligibility.workspaceId) {
        continue
      }
      if (!canResume(session, worktreeId)) {
        continue
      }
      result.push({ session, sourceWorkspaceId: worktreeId })
    }
    return result
  }, [sessions, getSessionResumeInChat, getSessionWorktreeInfo, canResume])

  if (hidden || (candidates.length < 2 && !running)) {
    return null
  }

  const label = t(
    'auto.components.right.sidebar.AiVaultPanel.splitChatsIntoWorkspaces',
    'Give each chat its own workspace'
  )

  const run = (): void => {
    setConfirmOpen(false)
    if (splitRunActive) {
      toast.error(
        t(
          'auto.components.right.sidebar.AiVaultPanel.splitChatsAlreadyRunning',
          'Chats are already opening in their own workspaces.'
        )
      )
      return
    }
    void runSplitChats(candidates, getOriginalPaneTarget)
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        title={label}
        onClick={() => setConfirmOpen(true)}
        disabled={running}
        className="size-6"
      >
        <LayoutPanelLeft className="size-3" />
      </Button>
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>
              {t(
                'auto.components.right.sidebar.AiVaultPanel.splitChatsConfirm',
                'Creates {{count}} workspaces, one per listed chat, and resumes each chat there. Each resumed chat starts its agent.',
                { count: candidates.length }
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setConfirmOpen(false)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button size="sm" onClick={run}>
              {t(
                'auto.components.right.sidebar.AiVaultPanel.splitChatsConfirmAction',
                'Create {{count}} workspaces',
                { count: candidates.length }
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
