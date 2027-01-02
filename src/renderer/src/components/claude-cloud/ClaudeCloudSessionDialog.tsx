import React, { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ButtonKeyHint } from '@/components/ui/ButtonKeyHint'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { launchClaudeCloudSession } from '@/lib/agent-session/launch/claude-cloud/launch-claude-cloud-session'
import { notifyAgentLaunchFailure } from '@/lib/agent-session/launch/failure/agent-launch-failure'
import {
  getScreenSubmitModifierLabel,
  handleScreenFormSubmitKey
} from '@/lib/keyboard/screen-submit-shortcut'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  claudeCloudRequestFromGoal,
  type ClaudeCloudRequest
} from '#shared/agent-launch/startup/claude-cloud-command'

function readId(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

export default function ClaudeCloudSessionDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const isOpen = useAppStoreKey('activeModal', (modal) => modal === 'claude-cloud-session')
  const modalData = useAppStoreKey('modalData')
  const worktreeId = readId(modalData.worktreeId) ?? ''
  const groupId = readId(modalData.groupId)
  const changedFiles = useAppStoreEntry('gitStatusByWorktree', worktreeId)
  const upstream = useAppStoreEntry('remoteStatusesByWorktree', worktreeId)
  const [goal, setGoal] = useState('')
  const [launching, setLaunching] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null)
  const launchingRef = useRef(false)
  const mountedRef = useMountedRef()
  const goalId = useId()
  const noticeId = useId()

  const unconfirmedMessage = (error: string): string =>
    t(
      'claudeCloud.dialog.unconfirmed',
      "Orca couldn't confirm the start, so this session may already be running. Check your Claude sessions before you start it again. Error: {{error}}",
      { error }
    )

  const launch = async (request: ClaudeCloudRequest): Promise<void> => {
    if (launchingRef.current || !worktreeId) {
      return
    }
    launchingRef.current = true
    setLaunching(true)
    setUnconfirmed(null)
    const outcome = await launchClaudeCloudSession({
      worktreeId,
      ...(groupId ? { groupId } : {}),
      request
    }).catch(() => {
      notifyAgentLaunchFailure('claude')
      return 'failed' as const
    })
    const mayRun = typeof outcome === 'object' ? outcome.unconfirmed : null
    launchingRef.current = false
    if (mountedRef.current) {
      setLaunching(false)
      setUnconfirmed(mayRun)
      if (outcome === 'launched') {
        appStoreActions.closeModal()
      }
    } else if (mayRun !== null) {
      notifyAgentLaunchFailure('claude', unconfirmedMessage(mayRun))
    }
  }

  const notice =
    upstream?.hasUpstream === false
      ? t(
          'claudeCloud.dialog.branchNotPushed',
          "This branch isn't pushed yet, so the cloud session may not have its commits."
        )
      : (upstream?.ahead ?? 0) > 0 || (changedFiles?.length ?? 0) > 0
        ? t(
            'claudeCloud.dialog.changesNotPushed',
            "This workspace has changes you haven't pushed. The cloud session won't have them."
          )
        : null

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !launchingRef.current) {
          appStoreActions.closeModal()
        }
      }}
    >
      <DialogContent size="form" scrollable busy={launching}>
        <form
          className="grid gap-4"
          onKeyDown={handleScreenFormSubmitKey}
          onSubmit={(event) => {
            event.preventDefault()
            if (goal.trim()) {
              void launch(claudeCloudRequestFromGoal(goal))
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('claudeCloud.dialog.title', 'New Claude Cloud Session')}</DialogTitle>
            <DialogDescription>
              {t(
                'claudeCloud.dialog.description',
                'Claude works on the goal in the cloud. A new terminal tab shows the link to follow it.'
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor={goalId}>{t('claudeCloud.dialog.goal', 'Goal')}</Label>
            <Textarea
              id={goalId}
              autoFocus
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
              aria-describedby={notice ? noticeId : undefined}
              placeholder={t(
                'claudeCloud.dialog.goalPlaceholder',
                'Fix the flaky checkout test and open a pull request'
              )}
              className="max-h-60 min-h-24"
            />
            {notice ? (
              <p id={noticeId} className="text-xs text-muted-foreground">
                {notice}
              </p>
            ) : null}
          </div>
          {unconfirmed === null ? null : (
            <DialogError>{unconfirmedMessage(unconfirmed)}</DialogError>
          )}
          <DialogFooter
            start={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={launching}
                onClick={() => void launch({ kind: 'resume' })}
              >
                {t('claudeCloud.dialog.resume', 'Resume a Session Here')}
              </Button>
            }
          >
            <DialogCancel />
            <Button type="submit" size="sm" disabled={launching || !goal.trim()}>
              {t('claudeCloud.dialog.start', 'Start')}
              <ButtonKeyHint modifierLabel={getScreenSubmitModifierLabel()} />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
