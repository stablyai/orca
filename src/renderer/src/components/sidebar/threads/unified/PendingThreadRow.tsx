import { X } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import { TextSweep } from '@/components/ui/text-sweep'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  getCreationProgressLabel,
  hasPendingCreationName,
  pendingCreationChatAgent,
  pendingCreationHeldChatMessage,
  pendingCreationTitle,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeStatusPromptField } from '#shared/agent-status/contracts/agent-status-field-normalization'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import type { Repo } from '#shared/repository/repo-types'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { useStartPageFocused } from '../../use-start-page-focused'
import { openPendingCreation } from '../../worktree-list/rows/open-pending-creation'
import { RowActionButton } from './RowDoneButton'
import { RowHoverControls } from './RowHoverControls'
import { ThreadMarkState } from './ThreadRowState'
import { ThreadRowFrame } from './ThreadRowFrame'
import { ThreadPlace, ThreadRowLines } from './ThreadRowLines'

/** The title its thread will open with, so the words stay when that row takes over. */
function pendingThreadTitle(entry: PendingWorktreeCreation, t: Translate): string {
  const message = getAgentRowPrimaryText({
    prompt: normalizeStatusPromptField(pendingCreationHeldChatMessage(entry))
  })
  if (message) {
    return message
  }
  if (hasPendingCreationName(entry)) {
    return pendingCreationTitle(entry, t)
  }
  return pendingCreationChatAgent(entry)
    ? t('threads.newChat', 'New chat')
    : t('startPage.newWorkspace', 'New workspace')
}

/** A thread whose workspace is still being created, or failed to be. */
export function PendingThreadRow({
  creationId,
  repo,
  view
}: {
  creationId: string
  repo: Repo | undefined
  view: UnifiedSidebarView
}): React.JSX.Element | null {
  const t = useTranslate()
  const entry = useAppStoreEntry('pendingWorktreeCreations', creationId)
  const startPageFocused = useStartPageFocused()
  const active = useAppStoreKey('activePendingCreationId', (id) => id === creationId)
  if (!entry) {
    return null
  }
  const failed = entry.status === 'error'
  const title = pendingThreadTitle(entry, t)
  const name = hasPendingCreationName(entry) ? pendingCreationTitle(entry, t) : undefined
  const workspace = name !== title ? name : undefined
  const progress = failed
    ? (entry.error ??
      t('auto.components.sidebar.PendingWorktreeRow.creationFailed', 'Creation failed'))
    : getCreationProgressLabel(entry, t)
  const agent = pendingCreationChatAgent(entry)
  // A project's heading already names it.
  const project = view.projectName && view.threadGroupBy !== 'repo' ? repo : undefined
  return (
    <ThreadRowFrame
      layout="detailed"
      label={[title, workspace, repo?.displayName, progress].filter(Boolean).join(', ')}
      selected={active && !startPageFocused}
      onOpen={() => openPendingCreation(creationId)}
    >
      <ThreadRowLines
        title={title}
        above={
          project ? (
            <ThreadPlace icon={<RepoMark repo={project} />} name={project.displayName} />
          ) : undefined
        }
        below={
          <>
            {view.workspaceName && workspace ? (
              <span aria-hidden className="max-w-1/2 truncate">
                {workspace}
              </span>
            ) : null}
            <span aria-hidden className="min-w-0 flex-1 truncate tabular-nums">
              {failed ? (
                <span className="text-destructive">{progress}</span>
              ) : (
                <TextSweep text={progress} />
              )}
            </span>
          </>
        }
        marks={
          view.agentIcon && agent ? (
            <span aria-hidden className="flex h-5 w-3.5 shrink-0 items-center justify-center">
              <AgentTypeIcon monochrome agentType={agent} size={14} />
            </span>
          ) : null
        }
        corner={
          <span className="flex h-5 min-w-0 items-center">
            <RowHoverControls
              time={view.status ? <ThreadMarkState mark={failed ? 'failed' : 'working'} /> : null}
            >
              <RowActionButton
                label={t(
                  'auto.components.sidebar.PendingWorktreeRow.af21e953d1',
                  'Cancel worktree creation'
                )}
                onAct={() => appStoreActions.removePendingWorktreeCreation(creationId)}
              >
                <X className="size-3.5" />
              </RowActionButton>
            </RowHoverControls>
          </span>
        }
      />
    </ThreadRowFrame>
  )
}
