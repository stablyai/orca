import React from 'react'
import { Link2, Loader2, MessagesSquare, RotateCcw, SquareTerminal } from 'lucide-react'
import { appStoreActions } from '@/store/actions'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { NativeChatEmptyState } from '@/components/native-chat/host-access/NativeChatEmptyState'
import { NATIVE_CHAT_APPEARANCE_ROOT_CLASS } from '@/components/native-chat/appearance/native-chat-appearance-style'
import { useNativeChatStoreAppearanceStyle } from '@/components/native-chat/appearance/use-native-chat-store-appearance-style'
import { PendingCreationStatusLine } from './PendingCreationStatusLine'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { WorktreeSetupSteps } from './WorktreeSetupSteps'
import { deriveWorktreeSetupSteps } from './worktree-setup-steps'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import {
  retryBackgroundWorktreeCreation,
  retryWithoutSetup,
  switchCreationToChat
} from '@/lib/workspace/creation/worktree-creation-flow'
import {
  canSwitchCreationToChat,
  getCreationProgressLabel,
  getVisibleCheckoutProgress,
  needsSetupDecision,
  pendingCreationTitle,
  type PendingWorktreeCreation,
  type WorktreeCreationRequest
} from '@/lib/workspace/creation/pending-worktree-creation'
import { linkedReviewNote } from '@/lib/workspace/creation/linked-review-note'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { getComposerWorkspaceSetupLabels } from '../new-workspace/setup/workspace-setup-composer-copy'
import WorktreeCreationTabStrip from './WorktreeCreationTabStrip'
import { formatElapsedTime, useWorktreeCreationClock } from './worktree-creation-clock'
import { VmBuildSheet } from './VmBuildSheet'
import { PaneCard } from '@/components/tab-group/panel/PaneCard'
import { useFailedSetupRepair } from '../runtime-access/rejected-host-repair'

/** Debounced in-frame creation placeholder: tab strip names the workspace while body shows status, enabling same-frame handoff without duplicating labels. */
export default function WorktreeCreationPanel({
  creationId,
  reserveCollapsedSidebarHeaderSpace = false
}: {
  creationId: string
  reserveCollapsedSidebarHeaderSpace?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const entry = useAppStoreEntry('pendingWorktreeCreations', creationId)
  const progressLabelId = React.useId()
  const preparingChat =
    entry?.status === 'creating' &&
    entry.phase === 'preparing' &&
    entry.request.showChatWhilePreparing &&
    entry.request.agent !== null
  // The chat status line owns its clock so only the elapsed label ticks.
  const now = useWorktreeCreationClock(entry?.status === 'creating' && !preparingChat)
  const repair = useFailedSetupRepair(
    creationId,
    entry?.request.workspaceRunContext?.hostId ?? entry?.request.executionHostId,
    entry?.status === 'error',
    t
  )
  if (!entry) {
    return null
  }

  const dismiss = (): void => appStoreActions.removePendingWorktreeCreation(creationId)
  const isError = entry.status === 'error'
  // Failed VM creations retain provisioning-vm phase so error and progress share the centered layout.
  const isVmCreation = entry.phase === 'provisioning-vm' && !entry.outcomeUnknown
  const title = pendingCreationTitle(entry, t)
  const writtenText = entry.outcomeUnknown ? userWrittenText(entry.request) : ''
  const elapsedLabel = formatElapsedTime(now - entry.startedAt, t)
  const checkoutProgress = getVisibleCheckoutProgress(entry)
  const agentLabel =
    entry.request.agent && canSwitchCreationToChat(entry)
      ? structuredAgentLabel(entry.request.agent)
      : null

  return (
    // data-creation-surface: the app-rail shell paints this with the frame, like a real tab group's canvas (main.css).
    <div data-creation-surface="" className="absolute inset-0 flex flex-col bg-background">
      <WorktreeCreationTabStrip
        title={title}
        isError={isError}
        reserveCollapsedSidebarHeaderSpace={reserveCollapsedSidebarHeaderSpace}
        onCancel={dismiss}
      />

      <PaneCard surfaceClassName={preparingChat ? undefined : 'bg-background p-3'}>
        {isVmCreation ? (
          // Keep the log fixed across provisioning/failure; swap only header and actions.
          <VmBuildSheet
            creationId={creationId}
            entry={entry}
            elapsedLabel={elapsedLabel}
            error={
              isError
                ? (entry.error ??
                  t(
                    'auto.components.worktree.creation.WorktreeCreationPanel.767951265d',
                    'Something went wrong while creating the worktree.'
                  ))
                : null
            }
            onCancel={dismiss}
            onRetry={() => retryBackgroundWorktreeCreation(creationId)}
            onDismiss={dismiss}
            onEditRecipe={() => {
              appStoreActions.openSettingsTarget({
                pane: 'experimental',
                repoId: null,
                sectionId: 'ephemeral-vms'
              })
              appStoreActions.openSettingsPage()
            }}
          />
        ) : isError ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="font-medium text-destructive">
              {t(
                'auto.components.worktree.creation.WorktreeCreationPanel.ed2a664f8b',
                'Couldn’t create worktree'
              )}
            </span>
            <span aria-live="polite" className="wrap-anywhere text-muted-foreground">
              {repair.message ??
                entry.error ??
                t(
                  'auto.components.worktree.creation.WorktreeCreationPanel.767951265d',
                  'Something went wrong while creating the worktree.'
                )}
            </span>
            {entry.errorHelp && !repair.state ? (
              <span className="basis-full text-muted-foreground">{entry.errorHelp}</span>
            ) : null}
            {writtenText ? (
              <div
                tabIndex={0}
                role="group"
                aria-label={t('auto.components.NewWorkspaceComposerCard.f8728aa4f9', 'Note')}
                className="max-h-40 basis-full overflow-y-auto rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 whitespace-pre-wrap wrap-anywhere text-foreground select-text scrollbar-sleek outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {writtenText}
              </div>
            ) : null}
            {!repair.state && needsSetupDecision(entry) ? (
              <button
                type="button"
                onClick={() => retryWithoutSetup(creationId)}
                className="text-foreground hover:underline"
              >
                {getComposerWorkspaceSetupLabels(t).kinds.setup.skipButtonLabel}
              </button>
            ) : null}
            {repair.state === 'rejected' ? (
              <button
                type="button"
                onClick={repair.openRepair}
                className="inline-flex items-center gap-1 text-foreground hover:underline"
              >
                <Link2 className="size-3" />
                {t('auto.components.sidebar.HostSectionHeaderMenu.repair', 'Re-pair…')}
              </button>
            ) : entry.outcomeUnknown ? null : (
              <button
                type="button"
                onClick={() => retryBackgroundWorktreeCreation(creationId)}
                className="inline-flex items-center gap-1 text-foreground hover:underline"
              >
                <RotateCcw className="size-3" />
                {t('auto.components.worktree.creation.WorktreeCreationPanel.34dd5ee38b', 'Retry')}
              </button>
            )}
            <button
              type="button"
              onClick={dismiss}
              className="text-muted-foreground hover:text-foreground hover:underline"
            >
              {t('auto.components.worktree.creation.WorktreeCreationPanel.dabd226118', 'Dismiss')}
            </button>
          </div>
        ) : preparingChat ? (
          <PreparingChat entry={entry} />
        ) : agentLabel ? (
          <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col items-center overflow-y-auto">
            <div className="my-auto flex w-full max-w-md flex-col gap-3 py-2 motion-safe:animate-in motion-safe:fade-in">
              <h2 className="flex items-center gap-2 text-sm font-medium">
                <SquareTerminal aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                {t(
                  'auto.components.worktree.creation.WorktreeCreationPanel.openInTerminal',
                  'Opening {{agent}} in Terminal',
                  { agent: agentLabel }
                )}
              </h2>
              <WorktreeSetupSteps
                steps={deriveWorktreeSetupSteps(entry, now)}
                agentLabel={agentLabel}
                error={null}
                onRetry={() => retryBackgroundWorktreeCreation(creationId)}
                onDismiss={dismiss}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.worktree.creation.WorktreeCreationPanel.queueInChat',
                    'Queue messages while you wait.'
                  )}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => switchCreationToChat(creationId)}
                >
                  <MessagesSquare aria-hidden />
                  {t(
                    'auto.components.worktree.creation.WorktreeCreationPanel.switchToChat',
                    'Switch to Chat'
                  )}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 max-w-3xl flex-col gap-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
              <span id={progressLabelId} className="tabular-nums">
                {getCreationProgressLabel(entry, t)}
              </span>
              <span className="whitespace-nowrap text-muted-foreground/70">{elapsedLabel}</span>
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
      {repair.dialog}
    </div>
  )
}

/** What Dismiss would take with it, without the note a picked PR or MR fills in. */
function userWrittenText({ note, linkedWorkItem, startPageDraft }: WorktreeCreationRequest) {
  const written = startPageDraft?.text.trim() || note.trim()
  const filledIn =
    linkedWorkItem?.type === 'pr' || linkedWorkItem?.type === 'mr'
      ? linkedReviewNote(linkedWorkItem.type, linkedWorkItem.number, linkedWorkItem.title).trim()
      : null
  return written === filledIn ? '' : written
}

function PreparingChat({ entry }: { entry: PendingWorktreeCreation }): React.JSX.Element {
  const style = useNativeChatStoreAppearanceStyle()
  return (
    <div
      data-native-chat-root="true"
      data-native-chat-scheme={style.colorScheme}
      style={style}
      className={cn(
        NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
        style.colorScheme === 'dark' && 'nc-d',
        style.colorScheme === 'light' && 'nc-l',
        'flex min-h-0 w-full flex-1 flex-col [container-type:size]'
      )}
    >
      <NativeChatEmptyState
        kind="empty"
        agent={entry.request.agent ?? undefined}
        status={<PendingCreationStatusLine entry={entry} />}
      />
    </div>
  )
}
