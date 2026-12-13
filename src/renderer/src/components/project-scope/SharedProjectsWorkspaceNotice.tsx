import React from 'react'
import { FolderLock } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useProjectScopedWorkspace } from '@/runtime/rpc/compatibility/use-project-scoped-host'
import { selectWorkspaceHasNoTabs } from '../wsl-host-stopped/WslHostStoppedWorkspaceNotice'

/** A workspace with no tabs would be blank on a connection limited to shared projects: no terminal seeds there. */
export function SharedProjectsWorkspaceNotice({
  worktreeId
}: {
  worktreeId: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const scoped = useProjectScopedWorkspace(worktreeId)
  // Why gated: the tab scan runs on every store change, and almost no workspace is limited.
  const empty = useAppStore(
    (state) => scoped && worktreeId !== null && selectWorkspaceHasNoTabs(state, worktreeId)
  )
  if (!empty) {
    return null
  }
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div
        role="status"
        data-shared-projects-workspace-notice=""
        className="flex max-w-xs flex-col items-center gap-2 px-4 text-center text-sm text-muted-foreground"
      >
        <FolderLock className="mb-1 size-7" strokeWidth={1.5} />
        <span className="font-medium text-foreground">
          {t('workspace.sharedProjectsOnly.title', 'Shared projects only')}
        </span>
        <span>
          {t(
            'workspace.sharedProjectsOnly.detail',
            'Open files from the Explorer to read and edit them. Terminals and agents aren’t available on this connection.'
          )}
        </span>
      </div>
    </div>
  )
}
