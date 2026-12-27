import { GitBranch } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getWorkspaceAttachmentDedupeKey } from '#shared/workspace-attachments/workspace-attachment-normalization'
import { getWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { WorkspaceAttachment, Worktree } from '#shared/worktree/types'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { getActivityThreadStatusPreview } from '@/lib/workspace/activity/activity-thread-display'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '@/lib/workspace/display/worktree-default-display-name'
import {
  workspaceAttachmentLabel,
  workspaceAttachmentProviderLabel
} from '@/lib/workspace/references/worktree-attachment-editing'

function ReviewReference({
  review,
  workspace
}: {
  review: WorkspaceAttachment
  workspace: Worktree
}): React.JSX.Element {
  const label = `${workspaceAttachmentProviderLabel(review)} ${workspaceAttachmentLabel(review)}`
  const { url } = review
  const parsed = url && URL.parse(url)
  if (
    !url ||
    !parsed ||
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username ||
    parsed.password
  ) {
    return <span>{label}</span>
  }
  return (
    <a
      href={parsed.href}
      className="text-foreground underline underline-offset-2 hover:text-primary"
      title={url}
      onClick={(event) =>
        openAppHttpLinkFromAnchor(event, workspace.id, workspace.hostId ?? LOCAL_EXECUTION_HOST_ID)
      }
    >
      {label}
    </a>
  )
}

function WorkspaceUpdate({ workspace }: { workspace: Worktree }): React.JSX.Element | null {
  const rows = useWorktreeAgentRows(workspace.id, true, workspace.hostId)
  let latest = -Infinity
  let update = workspace.comment?.trim()
  for (const { entry, rowSource } of rows) {
    const observed = entry.evidenceObservedAt ?? entry.updatedAt
    if (rowSource === 'subagent' || observed <= latest) {
      continue
    }
    const preview = getActivityThreadStatusPreview(entry)
    if (preview) {
      latest = observed
      update = preview
    }
  }
  return update ? (
    <p className="line-clamp-2 text-xs break-words text-muted-foreground">{update}</p>
  ) : null
}

export function JiraWorkspaceActivity({
  workspaces
}: {
  workspaces: readonly Worktree[]
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="border-b border-border/40 px-4 py-4">
      <h3 className="mb-3 text-[13px] font-medium text-foreground">
        {t('auto.components.TaskPage.linearWorktreesColumn', 'Workspaces')}
        <span className="ms-2 text-xs font-normal text-muted-foreground">{workspaces.length}</span>
      </h3>
      <ul className="space-y-3">
        {workspaces.map((workspace) => {
          const name = resolveWorktreeDisplayName(workspace)
          const branch = resolveWorktreeBranchLabel(workspace)
          const reviews = getWorkspaceAttachments(workspace).filter((item) => item.type !== 'issue')
          return (
            <li
              key={composeWorktreeHostIdentity(workspace.hostId, workspace.id)}
              className="space-y-1"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="min-w-0 truncate font-medium text-foreground" title={name}>
                  {name}
                </span>
                {branch && branch !== name ? (
                  <span className="flex min-w-0 items-center gap-1" title={branch}>
                    <GitBranch className="size-3 shrink-0" />
                    <span className="truncate font-mono">{branch}</span>
                  </span>
                ) : null}
                {reviews.map((review) => (
                  <ReviewReference
                    key={getWorkspaceAttachmentDedupeKey(review)}
                    review={review}
                    workspace={workspace}
                  />
                ))}
              </div>
              <WorkspaceUpdate workspace={workspace} />
            </li>
          )
        })}
      </ul>
    </section>
  )
}
