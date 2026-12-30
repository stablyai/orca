import React, { useEffect, useEffectEvent, useState } from 'react'
import { toast } from 'sonner'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { onWindowCloseCancelled } from '@/app-shell/shutdown/window-close-request-coordinator'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogWarning } from '@/components/ui/dialog-parts'
import type {
  DistroWorktreeMovePlan,
  DistroWorktreeMoveResult
} from '#shared/wsl-move/distro-worktree-move-types'
import { WslDriveLineEndingsChoice } from './WslDriveLineEndingsChoice'
import { WslDriveOldFolderFiles } from './WslDriveOldFolderFiles'
import { chatName } from './wsl-drive-worktree-move-copy'

/** Shows every folder a workspace leaves and gets; nothing changes before the button. */
export function WslDriveWorktreeMoveDialog({
  projectId,
  plan,
  runsWindowsGit,
  offersLineEndings,
  onCancel,
  onNotMoved
}: {
  projectId: string
  plan: Extract<DistroWorktreeMovePlan, { outcome: 'checked' }>
  runsWindowsGit: boolean
  offersLineEndings: boolean
  onCancel: () => void
  onNotMoved: (result: DistroWorktreeMoveResult) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [step, setStep] = useState<'review' | 'moving' | 'restarting' | 'unsettled'>('review')
  const [alignLineEndings, setAlignLineEndings] = useState(true)
  const isBusy = step !== 'review'
  const isRestarting = step === 'restarting' || step === 'unsettled'
  // The next start finishes the move; until then this must not block the window.
  const onRestartCancelled = useEffectEvent(() => onNotMoved({ outcome: 'move-pending' }))
  useEffect(() => {
    if (!isRestarting) {
      return
    }
    const unsubscribe = onWindowCloseCancelled(onRestartCancelled)
    // Cancelled in another window.
    window.addEventListener(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, onRestartCancelled)
    return () => {
      unsubscribe()
      window.removeEventListener(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, onRestartCancelled)
    }
  }, [isRestarting])
  const { distro, chats, nestedCheckouts } = plan
  const worktrees = plan.worktrees.filter((worktree) => worktree.canMove)
  const closedChats = chats?.filter(({ isOpen }) => !isOpen) ?? []
  const move = async (): Promise<void> => {
    setStep('moving')
    try {
      const result = await window.api.wslDriveProject.moveWorktrees({
        projectId,
        worktrees: worktrees.map(({ path, branch, commit, targetPath }) => ({
          path,
          branch,
          commit,
          targetPath
        })),
        alignLineEndings: offersLineEndings && alignLineEndings
      })
      if (result.outcome === 'restarting' || result.outcome === 'restarting-unsettled') {
        setStep(result.outcome === 'restarting' ? 'restarting' : 'unsettled')
      } else {
        onNotMoved(result)
      }
    } catch {
      setStep('review')
      toast.error(t('wslDriveWorktreeMove.failed', 'Orca could not move these workspaces.'))
    }
  }
  return (
    <Dialog open onOpenChange={(open) => (!open && !isBusy ? onCancel() : undefined)}>
      <DialogContent size="review" busy={isBusy} scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('wslDriveWorktreeMove.confirm.title', 'Move {{count}} workspaces to Windows?', {
              count: worktrees.length,
              defaultValue_one: 'Move one workspace to Windows?'
            })}
          </DialogTitle>
          <DialogDescription>
            {runsWindowsGit
              ? t(
                  'wslDriveWorktreeMove.confirm.whatOnWindowsGit',
                  'Orca recreates these workspaces in the new folders and then restarts.'
                )
              : t(
                  'wslDriveWorktreeMove.confirm.what',
                  'Orca recreates these workspaces in the new folders, switches this project to Git for Windows and then restarts.'
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-[13px] wrap-anywhere">
          <ul className="space-y-2">
            {worktrees.map(({ path, branch, commit, targetPath, onlyInOldFolder }) => (
              <li key={path} className="space-y-0.5 rounded-md border border-border px-3 py-2">
                <p className="font-medium">
                  {branch?.replace(/^refs\/heads\//, '') ??
                    t('wslDriveWorktreeMove.confirm.noBranch', 'No branch, at {{commit}}', {
                      commit: commit.slice(0, 7)
                    })}
                </p>
                <p className="text-muted-foreground">
                  {t('wslDriveWorktreeMove.confirm.from', 'From: {{path}}', { path })}
                </p>
                <p className="text-muted-foreground">
                  {t('wslDriveWorktreeMove.confirm.to', 'To: {{path}}', { path: targetPath })}
                </p>
                {onlyInOldFolder.total > 0 ? (
                  <DialogWarning>
                    {t(
                      'wslDriveWorktreeMove.confirm.ignoredFiles',
                      'These ignored files are not copied and exist only in the old folder:'
                    )}{' '}
                    <WslDriveOldFolderFiles files={onlyInOldFolder} />
                  </DialogWarning>
                ) : null}
              </li>
            ))}
          </ul>
          {worktrees.length > 1 ? (
            <p>
              {runsWindowsGit
                ? t(
                    'wslDriveWorktreeMove.confirm.togetherOnWindowsGit',
                    'They move together: if one can’t be recreated, all go back to their old folders.'
                  )
                : t(
                    'wslDriveWorktreeMove.confirm.together',
                    'They move together: if one can’t be recreated, all go back to their old folders and the project stays on WSL Git.'
                  )}
            </p>
          ) : null}
          <p>
            {t(
              'wslDriveWorktreeMove.confirm.oldFolders',
              'The old folders stay in {{distro}}, and Orca deletes nothing in them. The branches are then checked out in the new folders only.',
              { distro }
            )}
          </p>
          <p>
            {t(
              'wslDriveWorktreeMove.confirm.terminals',
              'Terminals in these workspaces close, and anything running in them stops. Their tabs reopen in the new folders.'
            )}
          </p>
          <p>
            {t(
              'wslDriveWorktreeMove.confirm.wslGit',
              'Git in WSL terminals can’t use the new folders.'
            )}
          </p>
          {plan.onDrive?.paths.length ? (
            <p>
              {t(
                'wslDriveWorktreeMove.confirm.onDrive',
                'These workspaces stay where they are and switch to Git for Windows: {{paths}}. Git in WSL terminals keeps working only in those on the same drive as the project.',
                { paths: plan.onDrive.paths.join(', ') }
              )}
            </p>
          ) : null}
          {nestedCheckouts.length > 0 ? (
            <p>
              {t(
                'wslDriveWorktreeMove.confirm.nested',
                'These checkouts are inside an old folder and stay there: {{paths}}',
                { paths: nestedCheckouts.join(', ') }
              )}
            </p>
          ) : null}
          {closedChats.length > 0 ? (
            <DialogWarning>
              {t(
                'wslDriveWorktreeMove.confirm.closedChats',
                '{{count}} closed chats stay in the history, but you may not be able to continue them in the new folder: {{names}}',
                {
                  count: closedChats.length,
                  defaultValue_one:
                    'One closed chat stays in the history, but you may not be able to continue it in the new folder: {{names}}',
                  names: closedChats.map(({ name }) => chatName(name, t)).join(', ')
                }
              )}
            </DialogWarning>
          ) : null}
          {chats === null ? (
            <DialogWarning>
              {t(
                'wslDriveWorktreeMove.confirm.chatsUnreadable',
                'Orca couldn’t read all saved chats. Closed chats stay in the history, but you may not be able to continue them in the new folder.'
              )}
            </DialogWarning>
          ) : null}
          {offersLineEndings ? (
            <WslDriveLineEndingsChoice
              id={`wsl-drive-worktree-move-line-endings-${projectId}`}
              checked={alignLineEndings}
              disabled={isBusy}
              onChange={setAlignLineEndings}
            />
          ) : null}
          {step === 'unsettled' ? (
            <p role="alert">
              {t(
                'wslDriveWorktreeMove.confirm.unsettled',
                'Git stopped halfway. Orca restarts and then finishes the move or puts all workspaces back.'
              )}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <DialogCancel />
          <Button type="button" size="sm" disabled={isBusy} onClick={() => void move()}>
            {step === 'review'
              ? t('wslDriveWorktreeMove.confirm.move', 'Move and restart')
              : step === 'moving'
                ? t('wslDriveWorktreeMove.confirm.moving', 'Moving…')
                : t('wslDriveWorktreeMove.confirm.restarting', 'Restarting…')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
