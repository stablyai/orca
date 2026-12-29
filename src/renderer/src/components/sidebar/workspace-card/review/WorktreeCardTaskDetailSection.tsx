import type { MouseEvent } from 'react'
import { Copy, Globe, ListTodo, MonitorUp, Pencil } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from '../details/WorktreeCardDetailSection'
import { DetailHeader } from '../metadata/WorktreeCardMetadataControls'
import { WorktreeCardReferenceItem, WorktreeCardReferenceRow } from './WorktreeCardReferenceRow'
import { WorktreeCardRowActionsMenu } from '../surface/WorktreeCardRowActionsMenu'
import { getWorkspaceAttachmentSourceLabel } from './workspace-attachment-source-label'
import {
  workspaceAttachmentLabel,
  workspaceAttachmentProviderLabel
} from '@/lib/workspace/references/worktree-attachment-editing'
import type { WorktreeCardTaskActionHandlers } from './worktree-card-task-actions'
import {
  getIssueTaskState,
  getLinearTaskState,
  type WorktreeTaskState
} from './worktree-task-state'
import type {
  WorktreeCardIssueDisplay,
  WorktreeCardJiraIssueDisplay,
  WorktreeCardLinearIssueDisplay
} from '../metadata/worktree-card-meta-types'

type CardTask = {
  item: WorkspaceAttachment
  title: string
  state: WorktreeTaskState | null
  labels?: string[]
}

// Why: expressing the card's tasks as attachments shares labels, sources and menus with linked rows.
function getCardTasks(
  issue: WorktreeCardIssueDisplay | null | undefined,
  linearIssue: WorktreeCardLinearIssueDisplay | null | undefined,
  jiraIssue: WorktreeCardJiraIssueDisplay | null | undefined,
  t?: Translate
): CardTask[] {
  const tasks: CardTask[] = []
  if (issue) {
    tasks.push({
      item: { provider: 'github', type: 'issue', number: issue.number, url: issue.url },
      title: issue.title,
      state: getIssueTaskState(issue.state, t),
      labels: issue.labels
    })
  }
  if (linearIssue) {
    tasks.push({
      item: {
        provider: 'linear',
        type: 'issue',
        number: 0,
        identifier: linearIssue.identifier,
        url: linearIssue.url
      },
      title: linearIssue.title,
      state: getLinearTaskState(linearIssue.stateName, linearIssue.stateType, t),
      labels: linearIssue.labels
    })
  }
  if (jiraIssue) {
    tasks.push({
      item: {
        provider: 'jira',
        type: 'issue',
        number: 0,
        identifier: jiraIssue.identifier,
        url: jiraIssue.url
      },
      title: jiraIssue.title,
      state: null
    })
  }
  return tasks
}

export function WorktreeCardTaskActions({
  item,
  url,
  isCardTask,
  actions,
  onOpenChange
}: {
  item: WorkspaceAttachment
  url?: string
  /** Card-level actions only target the card's own issue or task. */
  isCardTask: boolean
  actions: WorktreeCardTaskActionHandlers
  onOpenChange: (open: boolean) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const github = item.provider === 'github'
  const openInOrca = !isCardTask
    ? undefined
    : github
      ? actions.onOpenGitHubIssueInOrca
      : item.provider === 'linear'
        ? actions.onOpenLinearIssueInOrca
        : undefined
  const onEdit = isCardTask && github ? actions.onEditIssue : undefined
  const { onCopyLink, onOpenIssueInBrowser } = actions
  // Why: Copy link covers every row with a URL, so only URL-less, non-editable rows have no menu.
  if (!url && !onEdit) {
    return null
  }
  return (
    <WorktreeCardRowActionsMenu
      label={
        github
          ? t('auto.components.sidebar.WorktreeCardMeta.moreIssueActions', 'More issue actions')
          : t('auto.components.sidebar.WorktreeCardMeta.dbe2d18972', 'More {{value0}} actions', {
              value0: workspaceAttachmentProviderLabel(item)
            })
      }
      onOpenChange={onOpenChange}
    >
      {url && openInOrca ? (
        <DropdownMenuItem onClick={openInOrca}>
          <MonitorUp className="size-3.5" />
          {t('auto.components.sidebar.WorktreeCardMeta.2c67730e07', 'Open in Orca')}
        </DropdownMenuItem>
      ) : null}
      {url && onOpenIssueInBrowser ? (
        <DropdownMenuItem onClick={() => onOpenIssueInBrowser(url)}>
          <Globe className="size-3.5" />
          {t('auto.components.sidebar.WorktreeCardMeta.openInOrcaBrowser', 'Open in Orca browser')}
        </DropdownMenuItem>
      ) : null}
      {onEdit ? (
        <DropdownMenuItem onClick={onEdit}>
          <Pencil className="size-3.5" />
          {t('auto.components.sidebar.WorktreeCardMeta.807b13b9ec', 'Edit issue')}
        </DropdownMenuItem>
      ) : null}
      {url ? (
        <DropdownMenuItem onClick={() => onCopyLink(url)}>
          <Copy className="size-3.5" />
          {t('auto.components.sidebar.WorktreeCardMeta.copyLink', 'Copy link')}
        </DropdownMenuItem>
      ) : null}
    </WorktreeCardRowActionsMenu>
  )
}

export function WorktreeCardTaskDetailSection({
  issue,
  linearIssue,
  jiraIssue,
  stale,
  actions,
  onMenuOpenChange,
  onOpenLink,
  onManageLinks
}: {
  issue?: WorktreeCardIssueDisplay | null
  linearIssue?: WorktreeCardLinearIssueDisplay | null
  jiraIssue?: WorktreeCardJiraIssueDisplay | null
  /** Each state is the last known one. */
  stale?: boolean
  actions: WorktreeCardTaskActionHandlers
  onMenuOpenChange: (open: boolean) => void
  onOpenLink: (url: string, event: MouseEvent) => void
  onManageLinks?: (event: MouseEvent) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const tasks = getCardTasks(issue, linearIssue, jiraIssue, t)
  if (!tasks.length) {
    return null
  }
  return (
    <WorktreeCardDetailSection>
      <DetailHeader
        icon={<ListTodo className="size-3" />}
        label={t('workspace.links.tasks', 'Issues & tasks')}
        count={tasks.length}
        onAddReference={onManageLinks}
      />
      <WorktreeCardDetailSectionContent className="divide-y divide-border">
        {tasks.map(({ item, title, state, labels }) => (
          <WorktreeCardReferenceItem key={item.provider}>
            <WorktreeCardReferenceRow
              review={null}
              kind="issue"
              title={title}
              label={workspaceAttachmentLabel(item)}
              provider={workspaceAttachmentProviderLabel(item)}
              source={getWorkspaceAttachmentSourceLabel(item)}
              stale={stale}
              taskState={state}
              labels={labels}
              url={item.url}
              onOpen={onOpenLink}
              onManage={item.provider === 'github' ? actions.onEditIssue : undefined}
              actions={
                <WorktreeCardTaskActions
                  item={item}
                  url={item.url}
                  isCardTask
                  actions={actions}
                  onOpenChange={onMenuOpenChange}
                />
              }
            />
          </WorktreeCardReferenceItem>
        ))}
      </WorktreeCardDetailSectionContent>
    </WorktreeCardDetailSection>
  )
}
