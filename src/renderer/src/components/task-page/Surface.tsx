import React, { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import type { TaskPageGroups } from './task-page-groups'
import { TaskPageFrame } from './Frame'
import { ItsaplanConnectDialog } from '@/components/itsaplan-connect-dialog'

const LazyGitHubIssueDialog = lazyWithRetry(
  () =>
    import('./github/issue-creation/IssueDialog').then((m) => ({
      default: m.TaskPageGitHubIssueDialog
    })),
  { reloadKey: 'task-page-github-issue-dialog' }
)

const LazyLinearProjectDialog = lazyWithRetry(
  () =>
    import('./linear/creation/ProjectDialog').then((m) => ({
      default: m.TaskPageLinearProjectDialog
    })),
  { reloadKey: 'task-page-linear-project-dialog' }
)

const LazyLinearIssueDialog = lazyWithRetry(
  () =>
    import('./linear/creation/IssueDialog').then((m) => ({
      default: m.TaskPageLinearIssueDialog
    })),
  { reloadKey: 'task-page-linear-issue-dialog' }
)

const LazyJiraIssueDialog = lazyWithRetry(
  () =>
    import('./jira/creation/IssueDialog').then((m) => ({
      default: m.TaskPageJiraIssueDialog
    })),
  { reloadKey: 'task-page-jira-issue-dialog' }
)

const LazyGitLabDialog = lazyWithRetry(
  () =>
    import('./gitlab/Dialog').then((m) => ({
      default: m.TaskPageGitLabDialog
    })),
  { reloadKey: 'task-page-gitlab-dialog' }
)

const LazyLinearConnectDialog = lazyWithRetry(
  () =>
    import('./linear/ConnectDialog').then((m) => ({
      default: m.TaskPageLinearConnectDialog
    })),
  { reloadKey: 'task-page-linear-connect-dialog' }
)

const LazyJiraConnectDialog = lazyWithRetry(
  () =>
    import('./jira/ConnectDialog').then((m) => ({
      default: m.TaskPageJiraConnectDialog
    })),
  { reloadKey: 'task-page-jira-connect-dialog' }
)

const LazyItsaplanIssueDialog = lazyWithRetry(
  () =>
    import('./itsaplan/creation/IssueDialog').then((m) => ({
      default: m.TaskPageItsaplanIssueDialog
    })),
  { reloadKey: 'task-page-itsaplan-issue-dialog' }
)

/** Mounts a lazy dialog on first open and keeps it mounted so Radix exit animations complete. */
function DeferredTaskDialog({
  open,
  children
}: {
  open: boolean
  children: React.ReactNode
}): React.JSX.Element | null {
  if (!useLatchedOpen(open)) {
    return null
  }
  return <Suspense fallback={null}>{children}</Suspense>
}

export function TaskPageSurface({ groups }: { groups: TaskPageGroups }): React.JSX.Element {
  return (
    <div
      data-task-page=""
      className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-background text-foreground"
    >
      <TaskPageFrame groups={groups} />

      <DeferredTaskDialog open={groups.newGitHubIssue.newIssueOpen}>
        <LazyGitHubIssueDialog groups={groups} />
      </DeferredTaskDialog>

      <DeferredTaskDialog open={groups.newLinearProject.newLinearProjectOpen}>
        <LazyLinearProjectDialog groups={groups} />
      </DeferredTaskDialog>

      <DeferredTaskDialog open={groups.newLinearIssue.newLinearIssueOpen}>
        <LazyLinearIssueDialog groups={groups} />
      </DeferredTaskDialog>

      <DeferredTaskDialog open={groups.newJiraIssue.newJiraIssueOpen}>
        <LazyJiraIssueDialog groups={groups} />
      </DeferredTaskDialog>

      <DeferredTaskDialog open={groups.gitlabPage.gitlabDialogItem !== null}>
        <LazyGitLabDialog groups={groups} />
      </DeferredTaskDialog>

      <DeferredTaskDialog open={groups.connectDialogs.linearConnectOpen}>
        <LazyLinearConnectDialog groups={groups} />
      </DeferredTaskDialog>

      <DeferredTaskDialog open={groups.connectDialogs.jiraConnectOpen}>
        <LazyJiraConnectDialog groups={groups} />
      </DeferredTaskDialog>

      <DeferredTaskDialog open={groups.itsaplan.newItsaplanIssueOpen}>
        <LazyItsaplanIssueDialog groups={groups} />
      </DeferredTaskDialog>

      <ItsaplanConnectDialog
        open={groups.itsaplan.itsaplanConnectOpen}
        onOpenChange={groups.itsaplan.setItsaplanConnectOpen}
      />
    </div>
  )
}
