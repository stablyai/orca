import React from 'react'
import { Loader2, RotateCcw } from 'lucide-react'
import { useAppStore } from '@/store'
import { retryBackgroundWorktreeCreation } from '@/lib/workspace/creation/worktree-creation-flow'
import {
  getCreationProgressLabel,
  getVisibleCheckoutProgress
} from '@/lib/workspace/creation/pending-worktree-creation'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import WorktreeCreationTabStrip from './WorktreeCreationTabStrip'
import { formatElapsedTime } from './worktree-creation-clock'
import { VmBuildSheet } from './VmBuildSheet'
import { useVmBuildPanelCloud } from './use-vm-build-panel-cloud'
import { PaneCard } from '@/components/tab-group/panel/PaneCard'

/** Debounced in-frame creation placeholder: tab strip names the workspace while body shows status, enabling same-frame handoff without duplicating labels. */
export default function WorktreeCreationPanel({
  creationId,
  reserveCollapsedSidebarHeaderSpace = false
}: {
  creationId: string
  reserveCollapsedSidebarHeaderSpace?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const entry = useAppStore((s) => s.pendingWorktreeCreations[creationId])
  const progressLabelId = React.useId()
  const vm = useVmBuildPanelCloud(creationId, entry)
  if (!entry) {
    return null
  }

  const dismiss = (): void => useAppStore.getState().removePendingWorktreeCreation(creationId)
  const isError = entry.status === 'error'
  // Failed VM creations retain provisioning-vm phase so error and progress share the centered layout.
  const isVmCreation = vm.isVmBuild
  const title = entry.request.displayName || entry.request.name
  const elapsedLabel = formatElapsedTime(vm.elapsedMs)
  const checkoutProgress = getVisibleCheckoutProgress(entry)

  return (
    // data-creation-surface: the app-rail shell paints this with the frame, like a real tab group's canvas (main.css).
    <div data-creation-surface="" className="absolute inset-0 flex flex-col bg-background">
      <WorktreeCreationTabStrip
        title={title}
        isError={isError}
        reserveCollapsedSidebarHeaderSpace={reserveCollapsedSidebarHeaderSpace}
        onCancel={vm.leave}
      />
      {vm.deleteConfirm}

      <PaneCard surfaceClassName="bg-background p-3">
        {isVmCreation ? (
          // Keep the log fixed across provisioning/failure; swap only header and actions.
          <VmBuildSheet
            creationId={creationId}
            entry={entry}
            now={vm.now}
            elapsedLabel={elapsedLabel}
            error={
              isError
                ? (entry.error ??
                  t(
                    'auto.components.worktree.creation.WorktreeCreationPanel.somethingWentWrong',
                    'Something went wrong while creating the workspace.'
                  ))
                : null
            }
            onCancel={dismiss}
            onRetry={() => retryBackgroundWorktreeCreation(creationId)}
            onDismiss={vm.leave}
            onReturnToComposer={vm.returnToComposer}
            onEditRecipe={() => {
              const state = useAppStore.getState()
              state.openSettingsTarget({
                pane: 'experimental',
                repoId: null,
                sectionId: 'ephemeral-vms'
              })
              state.openSettingsPage()
            }}
          />
        ) : isError ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="font-medium text-destructive">
              {t(
                'auto.components.worktree.creation.VmBuildFailureCard.createFailedTitle',
                'Couldn’t create workspace'
              )}
            </span>
            <span className="text-muted-foreground">
              {entry.error ??
                t(
                  'auto.components.worktree.creation.WorktreeCreationPanel.somethingWentWrong',
                  'Something went wrong while creating the workspace.'
                )}
            </span>
            {entry.errorHelp ? (
              <span className="basis-full text-muted-foreground">{entry.errorHelp}</span>
            ) : null}
            <button
              type="button"
              onClick={() => retryBackgroundWorktreeCreation(creationId)}
              className="inline-flex items-center gap-1 text-foreground hover:underline"
            >
              <RotateCcw className="size-3" />
              {t('auto.components.worktree.creation.WorktreeCreationPanel.34dd5ee38b', 'Retry')}
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="text-muted-foreground hover:text-foreground hover:underline"
            >
              {t('auto.components.worktree.creation.WorktreeCreationPanel.dabd226118', 'Dismiss')}
            </button>
          </div>
        ) : (
          <div className="flex min-h-0 max-w-3xl flex-col gap-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
              <span id={progressLabelId} className="tabular-nums">
                {getCreationProgressLabel(entry, t)}
              </span>
              <span className="text-muted-foreground/70">{elapsedLabel}</span>
            </div>
            {checkoutProgress ? (
              <Progress
                value={checkoutProgress.percent}
                aria-labelledby={progressLabelId}
                className="h-1.5 max-w-xs"
              />
            ) : null}
          </div>
        )}
      </PaneCard>
    </div>
  )
}
