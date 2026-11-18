import React, { useCallback, useMemo } from 'react'
import { useIsCloudWorkspace } from '@/lib/orca-cloud/orca-cloud-workspace-store'
import { WorkspaceHostGlyph } from '@/components/orca-cloud/WorkspaceHostGlyph'
import { Copy, FolderGit2, GitBranch, LocateFixed } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { RepoBadgeMark } from '@/components/repo/RepoBadgeLabel'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { getWorktreeGitIdentityDisplay } from '../../../../../shared/worktree/row-display/git-identity-display'
import { jumpToWorktreeFromSidebar } from '@/lib/workspace/activation/worktree-jump-navigation'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { getWorktreeRowLocalPathOpenOwner } from '@/lib/workspace/ownership/worktree-row-open-in-owner'
import { cn } from '@/lib/class-names'
import {
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import CommentMarkdown from '../../comment-markdown/CommentMarkdown'
import { getTranslatedExecutionHostLabel } from '../../../runtime/hosts/display/execution-host-label'
import {
  DetailHeader,
  MetadataActionIcon
} from '../../sidebar/workspace-card/metadata/WorktreeCardMetadataControls'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from '../../sidebar/workspace-card/details/WorktreeCardDetailSection'
import { EventTime, ThreadAgentStateIndicator } from '../thread-list/activity-thread-controls'
import {
  activityThreadRowCopy,
  threadAgentStateLabel
} from '../threads/activity-thread-presentation'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { runtimeEnvironmentDisplayName } from '../../../../../shared/remote-runtime/host-catalog/orca-cloud-environment-name'

export function ActivityThreadHoverCardSummary({
  thread,
  settings,
  onJumpToWorkspace,
  canJumpToWorkspace
}: {
  thread: AgentPaneThread
  settings: GlobalSettings | null | undefined
  onJumpToWorkspace?: (event: React.MouseEvent) => void
  canJumpToWorkspace?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { worktree, repo } = thread
  const isCloud = useIsCloudWorkspace(worktree.id)
  const sshTargetLabels = useAppStore((s) => s.sshTargetLabels)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const executionHostId = getWorktreeExecutionHostId(worktree, repo ?? undefined)
  const parsedHost = parseExecutionHostId(executionHostId)
  const hostLabelOverrides = useMemo(() => getHostDisplayLabelOverrides(settings), [settings])
  const customHostDisplayLabel = useMemo(() => {
    const override = hostLabelOverrides.get(executionHostId)
    if (override) {
      return override
    }
    if (parsedHost?.kind === 'runtime') {
      const environment = runtimeEnvironments.find((entry) => entry.id === parsedHost.environmentId)
      if (environment?.name) {
        return runtimeEnvironmentDisplayName(environment)
      }
    }
    if (parsedHost?.kind === 'ssh') {
      const target = sshTargetLabels.get(parsedHost.targetId)
      if (target) {
        return target
      }
    }
    return null
  }, [executionHostId, hostLabelOverrides, parsedHost, runtimeEnvironments, sshTargetLabels])
  const hostDisplayLabel =
    customHostDisplayLabel ?? getTranslatedExecutionHostLabel(executionHostId)
  const branchIdentityDisplay = useMemo(() => getWorktreeGitIdentityDisplay(worktree), [worktree])
  const { taskTitle, needsAttention } = activityThreadRowCopy(thread, t)
  const workspaceTitle = getActivityThreadWorkspaceTitle(worktree)
  const copyPathLabel = t('auto.components.activity.ActivityThreadHoverCard.copyPath', 'Copy path')

  const isKnownWorktree = useAppStore((s) =>
    Boolean(s.getKnownWorktreeById(worktree.id, executionHostId))
  )
  const canJump = canJumpToWorkspace ?? isKnownWorktree

  const handleJumpToWorkspace = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      if (onJumpToWorkspace) {
        onJumpToWorkspace(event)
      } else {
        const state = useAppStore.getState()
        if (state.getKnownWorktreeById(worktree.id, executionHostId)) {
          state.acknowledgeAgents([thread.paneKey], undefined, 'explicit')
          jumpToWorktreeFromSidebar(worktree.id, { executionHostId })
        }
      }
    },
    [executionHostId, onJumpToWorkspace, thread.paneKey, worktree.id]
  )

  const handleCopyPath = useCallback(async () => {
    if (!worktree.path) {
      return
    }
    try {
      const owner = getWorktreeRowLocalPathOpenOwner(
        useAppStore.getState(),
        worktree,
        repo?.connectionId
      )
      await window.api.ui.writeClipboardText(formatClipboardFilePath(worktree.path, owner))
      toast.success(
        translate(
          'auto.components.activity.ActivityThreadHoverCard.pathCopied',
          'Path copied to clipboard'
        )
      )
    } catch {
      toast.error(
        translate(
          'auto.components.activity.ActivityThreadHoverCard.copyPathFailed',
          'Failed to copy path'
        )
      )
    }
  }, [repo?.connectionId, worktree])

  return (
    <>
      <div className="space-y-1.5 border-b border-border/40 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex shrink-0">
              <AgentTypeIcon agentType={thread.agentType} size={14} />
            </span>
            <span className="truncate text-[12px] font-semibold text-foreground">
              {formatAgentTypeLabel(thread.agentType)}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <ThreadAgentStateIndicator thread={thread} />
            <span
              className={cn(
                'text-[11px] font-medium capitalize',
                needsAttention ? 'text-agent-question-text' : 'text-muted-foreground'
              )}
            >
              {threadAgentStateLabel(thread, t)}
            </span>
            <span className="text-muted-foreground/40">•</span>
            <EventTime timestamp={thread.latestTimestamp} compact />
          </div>
        </div>

        <div className="break-words text-[13px] font-semibold leading-snug text-foreground">
          {taskTitle}
        </div>

        {thread.responsePreview ? (
          <div className="max-h-36 overflow-y-auto break-words rounded-md border border-border/40 bg-accent/40 p-2 text-[11.5px] leading-relaxed text-foreground/80 scrollbar-sleek">
            <CommentMarkdown
              content={thread.responsePreview}
              singleTildeStrikethrough={false}
              className="text-[11.5px] leading-relaxed [&_*]:!m-0 [&_*]:!p-0"
            />
          </div>
        ) : null}
      </div>

      <WorktreeCardDetailSection>
        <DetailHeader
          icon={<FolderGit2 className="size-3 text-muted-foreground" />}
          label={t('auto.components.activity.ActivityThreadHoverCard.workspace', 'Workspace')}
          actions={
            canJump ? (
              <MetadataActionIcon
                label={t(
                  'auto.components.activity.ActivityThreadHoverCard.jumpToWorkspace',
                  'Jump to workspace'
                )}
                onClick={handleJumpToWorkspace}
              >
                <LocateFixed className="size-3" />
              </MetadataActionIcon>
            ) : null
          }
        />
        <WorktreeCardDetailSectionContent className="space-y-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {repo ? (
              <div className="flex shrink-0 items-center gap-1 rounded-[4px] border border-border bg-accent px-1.5 py-0.5 dark:border-border/60 dark:bg-accent/50">
                <RepoBadgeMark color={repo.badgeColor} />
                <span className="max-w-[7rem] truncate text-[10px] font-semibold lowercase text-foreground">
                  {repo.displayName}
                </span>
              </div>
            ) : null}
            <span className="truncate text-[12.5px] font-semibold text-foreground">
              {workspaceTitle}
            </span>
          </div>

          {branchIdentityDisplay ? (
            <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
              <GitBranch className="size-3 shrink-0" />
              <span className="truncate">
                {branchIdentityDisplay.kind === 'branch'
                  ? branchIdentityDisplay.branchName
                  : branchIdentityDisplay.sidebarLabel}
              </span>
            </div>
          ) : null}

          <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <WorkspaceHostGlyph
              worktreeId={worktree.id}
              hostId={executionHostId}
              badgeRingClassName="bg-popover"
            />
            <span className="truncate font-medium">
              {isCloud ? t('orcaCloudWorkspace.productName', 'Orca Cloud') : hostDisplayLabel}
            </span>
          </div>

          {worktree.path ? (
            <div className="flex items-center justify-between gap-1.5 rounded border border-border/30 bg-accent/40 px-2 py-1 font-mono text-[10.5px] text-muted-foreground">
              <span className="truncate" title={worktree.path}>
                {worktree.path}
              </span>
              <MetadataActionIcon label={copyPathLabel} onClick={handleCopyPath}>
                <Copy className="size-2.5" />
              </MetadataActionIcon>
            </div>
          ) : null}
        </WorktreeCardDetailSectionContent>
      </WorktreeCardDetailSection>
    </>
  )
}
