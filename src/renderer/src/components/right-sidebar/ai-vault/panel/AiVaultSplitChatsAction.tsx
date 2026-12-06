import { useMemo, useState } from 'react'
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
import type { AiVaultResumeInChatEligibility } from '../session-actions/ai-vault-session-resume-in-chat'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

type SplitCandidate = { session: AiVaultSession; sourceWorkspaceId: string }

/** Give every listed chat that can resume its own workspace, one at a time so agents start sequentially. */
export function AiVaultSplitChatsAction({
  sessions,
  getSessionResumeInChat
}: {
  sessions: readonly AiVaultSession[]
  getSessionResumeInChat: (session: AiVaultSession) => AiVaultResumeInChatEligibility
}) {
  const t = useTranslate()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [running, setRunning] = useState(false)
  const { canResume } = useAiVaultResumeInNewWorkspace()
  const candidates = useMemo(() => {
    const result: SplitCandidate[] = []
    for (const session of sessions) {
      const eligibility = getSessionResumeInChat(session)
      if (eligibility.available && canResume(session, eligibility.workspaceId)) {
        result.push({ session, sourceWorkspaceId: eligibility.workspaceId })
      }
    }
    return result
  }, [sessions, getSessionResumeInChat, canResume])

  if (candidates.length < 2 && !running) {
    return null
  }

  const label = t(
    'auto.components.right.sidebar.AiVaultPanel.splitChatsIntoWorkspaces',
    'Give each chat its own workspace'
  )

  const run = async (): Promise<void> => {
    setConfirmOpen(false)
    setRunning(true)
    const toastId = toast.loading(
      translate(
        'auto.components.right.sidebar.AiVaultPanel.splitChatsProgress',
        'Opening chats in their own workspaces: {{done}} of {{total}}',
        { done: 0, total: candidates.length }
      )
    )
    let opened = 0
    for (const [index, candidate] of candidates.entries()) {
      const settlement = await resumeAiVaultSessionInNewWorkspace(
        candidate.session,
        candidate.sourceWorkspaceId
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
    setRunning(false)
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
            <Button size="sm" onClick={() => void run()}>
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
