import React from 'react'
import { FolderOpen } from 'lucide-react'

import { LinearIssueEditSection } from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-section'
import type { LinearEditState } from '@/components/task-page/linear/item-drawer/linear-item-drawer-types'
import { useTranslate } from '@/i18n/use-translate'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { LinearIssueProjectSelector } from './linear-issue-project-selector'

const SIDEBAR_SURFACE_STYLE: React.CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--foreground) 2%, var(--editor-surface))'
}

function LinearIssueWorkspaceAttachmentSection({
  label,
  onOpen
}: {
  label: string | null
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="space-y-1 border-t border-border/50 pt-3">
      <div className="px-2 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t('auto.components.LinearIssueWorkspace.workspaceSection', 'Workspace')}
      </div>
      {label ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={t(
            'auto.components.LinearIssueWorkspace.openAttachedWorkspace',
            'Open workspace attached to issue'
          )}
          className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-[13px] font-medium text-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </button>
      ) : (
        <div className="px-2 py-1 text-xs text-muted-foreground">
          {t('auto.components.LinearIssueWorkspace.noWorkspaceYet', 'None yet')}
        </div>
      )}
    </section>
  )
}

export function LinearIssueWorkspaceSidebar({
  issue,
  editState,
  attachedWorkspaceLabel,
  onOpenAttachedWorkspace,
  sourceContext
}: {
  issue: LinearIssue
  editState: LinearEditState
  attachedWorkspaceLabel: string | null
  onOpenAttachedWorkspace: () => void
  sourceContext?: TaskSourceContext | null
}): React.JSX.Element {
  return (
    <aside
      style={SIDEBAR_SURFACE_STYLE}
      className="space-y-4 border-t border-border/60 p-4 lg:h-full lg:overflow-y-auto lg:border-t-0 lg:border-l lg:scrollbar-sleek"
    >
      <LinearIssueEditSection
        issue={issue}
        editState={editState}
        layout="properties"
        sourceContext={sourceContext}
      />
      <div className="border-t border-border/50 pt-3">
        <LinearIssueProjectSelector issue={issue} sourceContext={sourceContext} />
      </div>
      <LinearIssueWorkspaceAttachmentSection
        label={attachedWorkspaceLabel}
        onOpen={onOpenAttachedWorkspace}
      />
    </aside>
  )
}
