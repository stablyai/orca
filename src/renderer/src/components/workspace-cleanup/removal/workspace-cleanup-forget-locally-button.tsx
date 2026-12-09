import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { resolveWorkspaceCleanupRemovalHostId } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { useAppStore } from '@/store'
import { runWorktreeDelete } from '@/components/sidebar/workspace-actions/deletion/delete-worktree-flow'
import { canForgetWorkspaceCleanupCandidateLocally } from './workspace-cleanup-forget-eligibility'

export function openWorkspaceCleanupForgetLocally(candidate: WorkspaceCleanupCandidate): void {
  if (!canForgetWorkspaceCleanupCandidateLocally(candidate, useAppStore.getState())) {
    return
  }
  const expectedHostId = resolveWorkspaceCleanupRemovalHostId(candidate)
  if (!expectedHostId) {
    return
  }
  runWorktreeDelete(candidate.worktreeId, { expectedHostId })
}

export function WorkspaceCleanupForgetLocallyButton({
  candidate,
  onForget
}: {
  candidate: WorkspaceCleanupCandidate
  onForget: (candidate: WorkspaceCleanupCandidate) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.sidebar.ForgetSshWorkspaceDialog.forget', 'Remove from Orca')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          onClick={() => onForget(candidate)}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
