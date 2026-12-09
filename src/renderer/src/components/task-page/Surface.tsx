import React, { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import type { TaskPageComposerActionsModel } from './use-task-page-composer-actions'
import { TaskPageFrame } from './Frame'
import { ItsaplanConnectDialog } from '@/components/itsaplan-connect-dialog'

type TaskDialogProps = { model: TaskPageComposerActionsModel }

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
  Dialog,
  model
}: {
  open: boolean
  Dialog: React.ComponentType<TaskDialogProps>
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  if (!useLatchedOpen(open)) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <Dialog model={model} />
    </Suspense>
  )
}

export function TaskPageSurface({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element {
  return (
    <div
      data-task-page=""
      className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-background text-foreground"
    >
      <TaskPageFrame model={model} />

      <DeferredTaskDialog open={model.newIssueOpen} Dialog={LazyGitHubIssueDialog} model={model} />

      <DeferredTaskDialog
        open={model.newLinearProjectOpen}
        Dialog={LazyLinearProjectDialog}
        model={model}
      />

      <DeferredTaskDialog
        open={model.newLinearIssueOpen}
        Dialog={LazyLinearIssueDialog}
        model={model}
      />

      <DeferredTaskDialog
        open={model.newJiraIssueOpen}
        Dialog={LazyJiraIssueDialog}
        model={model}
      />

      <DeferredTaskDialog
        open={model.gitlabDialogItem !== null}
        Dialog={LazyGitLabDialog}
        model={model}
      />

      <DeferredTaskDialog
        open={model.linearConnectOpen}
        Dialog={LazyLinearConnectDialog}
        model={model}
      />

      <DeferredTaskDialog
        open={model.jiraConnectOpen}
        Dialog={LazyJiraConnectDialog}
        model={model}
      />

      <DeferredTaskDialog
        open={model.newItsaplanIssueOpen}
        Dialog={LazyItsaplanIssueDialog}
        model={model}
      />

      <ItsaplanConnectDialog
        open={model.itsaplanConnectOpen}
        onOpenChange={model.setItsaplanConnectOpen}
      />
    </div>
  )
}
