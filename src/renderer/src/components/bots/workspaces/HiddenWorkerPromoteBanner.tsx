import React, { useState } from 'react'
import { FolderInput } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { unnestWorktrees } from '@/components/sidebar/workspace-actions/parenting/worktree-unnest'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import { useBotHiddenWorktreeIdentities } from './use-bot-listed-worktree-identities'

/** Quiet right-sidebar bar shown while viewing a private bot worker worktree hidden from the Projects sidebar. */
export function HiddenWorkerPromoteBanner({
  worktree
}: {
  worktree: Worktree
}): React.JSX.Element | null {
  const t = useTranslate()
  const [promoting, setPromoting] = useState(false)
  const hiddenIdentities = useBotHiddenWorktreeIdentities()
  if (
    worktree.isArchived ||
    worktree.isMainWorktree ||
    worktree.id.startsWith('folder:') ||
    !hiddenIdentities.has(getWorktreeHostIdentity(worktree))
  ) {
    return null
  }
  const promote = (): void => {
    setPromoting(true)
    void unnestWorktrees([worktree], appStoreActions.updateWorktreeLineage).finally(() => {
      setPromoting(false)
    })
  }
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-2xs text-muted-foreground">
      <span className="min-w-0 truncate">
        {t('bots.workspaces.hiddenWorkerNote', 'Private worker worktree (hidden from sidebar)')}
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="shrink-0"
        disabled={promoting}
        onClick={promote}
      >
        <FolderInput className="size-3" />
        {t('bots.workspaces.showInSidebar', 'Show in sidebar')}
      </Button>
    </div>
  )
}
