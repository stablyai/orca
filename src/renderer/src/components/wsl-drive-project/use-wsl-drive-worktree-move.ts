import { useState } from 'react'
import { toast } from 'sonner'
import { useRestartCancelled } from '@/app-shell/shutdown/use-restart-cancelled'
import type { Translate } from '@/i18n/use-translate'
import type {
  DistroWorktreeMovePlan,
  DistroWorktreeMoveResult
} from '#shared/wsl-move/distro-worktree-move-types'

type MovableWorktree = Extract<
  Extract<DistroWorktreeMovePlan, { outcome: 'checked' }>['worktrees'][number],
  { canMove: true }
>

/** Recreates the workspaces in their new folders; a move that starts ends in a restart. */
export function useWslDriveWorktreeMove({
  projectId,
  t,
  offersLineEndings,
  onNotMoved
}: {
  projectId: string
  t: Translate
  offersLineEndings: boolean
  onNotMoved: (result: DistroWorktreeMoveResult) => void
}): {
  step: 'review' | 'moving' | 'restarting' | 'unsettled'
  isBusy: boolean
  move: (worktrees: readonly MovableWorktree[]) => Promise<void>
  alignLineEndings: boolean
  setAlignLineEndings: (align: boolean) => void
} {
  const [step, setStep] = useState<'review' | 'moving' | 'restarting' | 'unsettled'>('review')
  const [alignLineEndings, setAlignLineEndings] = useState(true)
  const isRestarting = step === 'restarting' || step === 'unsettled'
  // The next start finishes the move; until then this must not block the window.
  useRestartCancelled(isRestarting, () => onNotMoved({ outcome: 'move-pending' }))
  const move = async (worktrees: readonly MovableWorktree[]): Promise<void> => {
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
  return { step, isBusy: step !== 'review', move, alignLineEndings, setAlignLineEndings }
}
