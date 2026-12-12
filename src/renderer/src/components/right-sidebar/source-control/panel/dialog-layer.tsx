import React, { Suspense } from 'react'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { BaseRefPicker as BaseRefPickerComponent } from '@/components/source-control/BaseRefPicker'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { SourceControlAgentActionDialog as SourceControlAgentActionDialogComponent } from '../ai/SourceControlAgentActionDialog'
import type { SourceControlTextGenerationDialog as SourceControlTextGenerationDialogComponent } from '../ai/text-generation-dialog'
import { SourceControlDiscardDialog } from '../commit/discard-dialog'

const BaseRefPicker = lazy(() =>
  import('@/components/source-control/BaseRefPicker').then((m) => ({ default: m.BaseRefPicker }))
)
const SourceControlAgentActionDialog = lazy(() =>
  import('../ai/SourceControlAgentActionDialog').then((m) => ({
    default: m.SourceControlAgentActionDialog
  }))
)
const SourceControlTextGenerationDialog = lazy(() =>
  import('../ai/text-generation-dialog').then((m) => ({
    default: m.SourceControlTextGenerationDialog
  }))
)

type AgentDialogProps = React.ComponentProps<typeof SourceControlAgentActionDialogComponent>
type BaseRefPickerProps = React.ComponentProps<typeof BaseRefPickerComponent>
type DiscardDialogProps = React.ComponentProps<typeof SourceControlDiscardDialog>
type TextGenerationDialogProps = React.ComponentProps<
  typeof SourceControlTextGenerationDialogComponent
>

export function SourceControlDialogLayer({
  clearNotesOpen,
  clearNotesDescription,
  clearNotesCount,
  isClearingNotes,
  onDismissClearNotes,
  onConfirmClearNotes,
  pendingDiscard,
  onCancelDiscard,
  onConfirmDiscard,
  baseRefDialogOpen,
  onBaseRefDialogOpenChange,
  baseRefRepoId,
  baseRefHostId,
  pickerBaseRef,
  onSelectBaseRef,
  onUsePrimaryBaseRef,
  sourceControlAiActionsVisible,
  resolveConflictsEditor,
  resolveConflictsComposerOpen,
  recoveryContext,
  onResolveConflictsComposerOpenChange,
  resolveConflictsPrompt,
  worktreeId,
  groupId,
  connectionId,
  repoId,
  launchPlatform,
  savedResolveConflictsAgentId,
  savedResolveConflictsCommandInputTemplate,
  savedResolveConflictsAgentArgs,
  onSaveAgentDefault,
  onOpenSourceControlAiSettings,
  commitGenerationDialogOpen,
  onCommitGenerationDialogOpenChange,
  pullRequestGenerationDialogOpen,
  onPullRequestGenerationDialogOpenChange,
  settings,
  repo,
  discoveryHostKey,
  linkedIssue,
  onGenerateCommitMessage,
  onSaveCommitMessageDefaults,
  onGeneratePullRequestFields,
  onSavePullRequestDefaults
}: {
  clearNotesOpen: boolean
  clearNotesDescription: string
  clearNotesCount: number
  isClearingNotes: boolean
  onDismissClearNotes: () => void
  onConfirmClearNotes: () => void
  pendingDiscard: DiscardDialogProps['pendingDiscard']
  onCancelDiscard: DiscardDialogProps['onCancel']
  onConfirmDiscard: DiscardDialogProps['onConfirm']
  baseRefDialogOpen: boolean
  onBaseRefDialogOpenChange: (open: boolean) => void
  baseRefHostId?: BaseRefPickerProps['hostId']
  baseRefRepoId: string
  pickerBaseRef: BaseRefPickerProps['currentBaseRef']
  onSelectBaseRef: BaseRefPickerProps['onSelect']
  onUsePrimaryBaseRef: NonNullable<BaseRefPickerProps['onUsePrimary']>
  sourceControlAiActionsVisible: boolean
  resolveConflictsEditor: Partial<AgentDialogProps>
  resolveConflictsComposerOpen: boolean
  recoveryContext?: AgentDialogProps['recoveryContext']
  onResolveConflictsComposerOpenChange: AgentDialogProps['onOpenChange']
  resolveConflictsPrompt: string
  worktreeId: AgentDialogProps['worktreeId']
  groupId: AgentDialogProps['groupId']
  connectionId: AgentDialogProps['connectionId']
  repoId: AgentDialogProps['repoId']
  launchPlatform: AgentDialogProps['launchPlatform']
  savedResolveConflictsAgentId: AgentDialogProps['savedAgentId']
  savedResolveConflictsCommandInputTemplate: AgentDialogProps['savedCommandInputTemplate']
  savedResolveConflictsAgentArgs: AgentDialogProps['savedAgentArgs']
  onSaveAgentDefault: AgentDialogProps['onSaveAgentDefault']
  onOpenSourceControlAiSettings: AgentDialogProps['onOpenSettings']
  commitGenerationDialogOpen: boolean
  onCommitGenerationDialogOpenChange: TextGenerationDialogProps['onOpenChange']
  pullRequestGenerationDialogOpen: boolean
  onPullRequestGenerationDialogOpenChange: TextGenerationDialogProps['onOpenChange']
  settings: TextGenerationDialogProps['settings']
  repo: TextGenerationDialogProps['repo']
  discoveryHostKey: string
  linkedIssue: TextGenerationDialogProps['linkedIssue']
  onGenerateCommitMessage: TextGenerationDialogProps['onGenerate']
  onSaveCommitMessageDefaults: TextGenerationDialogProps['onSaveDefaults']
  onGeneratePullRequestFields: TextGenerationDialogProps['onGenerate']
  onSavePullRequestDefaults: TextGenerationDialogProps['onSaveDefaults']
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <Dialog
        open={clearNotesOpen}
        onOpenChange={(open) => {
          if (!open && !isClearingNotes) {
            onDismissClearNotes()
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">
              {t('auto.components.right.sidebar.SourceControl.574d2f4413', 'Clear Notes')}
            </DialogTitle>
            <DialogDescription className="text-xs">{clearNotesDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onDismissClearNotes}
              disabled={isClearingNotes}
            >
              {t('auto.components.right.sidebar.SourceControl.05bb8f4a48', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={onConfirmClearNotes}
              disabled={isClearingNotes || clearNotesCount === 0}
            >
              <Trash2 className="size-4" />
              {t('auto.components.right.sidebar.SourceControl.574d2f4413', 'Clear Notes')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SourceControlDiscardDialog
        pendingDiscard={pendingDiscard}
        onCancel={onCancelDiscard}
        onConfirm={onConfirmDiscard}
      />

      <Dialog open={baseRefDialogOpen} onOpenChange={onBaseRefDialogOpenChange}>
        <DialogContent className="flex max-h-[min(85vh,36rem)] max-w-xl flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle className="text-sm">
              {t('auto.components.right.sidebar.SourceControl.476b77745b', 'Change Base Ref')}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {t(
                'auto.components.right.sidebar.SourceControl.c9ad22888e',
                'Pick the branch compare target for this repository.'
              )}
            </DialogDescription>
          </DialogHeader>
          {/* Why: overflow clips the search field's 3px focus ring; -m-1/p-1 makes room without shifting it. */}
          <div className="-m-1 min-h-0 overflow-y-auto p-1 scrollbar-sleek">
            {baseRefDialogOpen ? (
              <Suspense fallback={null}>
                <BaseRefPicker
                  repoId={baseRefRepoId}
                  hostId={baseRefHostId}
                  currentBaseRef={pickerBaseRef}
                  onSelect={onSelectBaseRef}
                  onUsePrimary={onUsePrimaryBaseRef}
                />
              </Suspense>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      {sourceControlAiActionsVisible && resolveConflictsComposerOpen ? (
        <Suspense fallback={null}>
          <SourceControlAgentActionDialog
            open
            onOpenChange={onResolveConflictsComposerOpenChange}
            actionId="resolveConflicts"
            recoveryContext={recoveryContext}
            title={t(
              'auto.components.right.sidebar.SourceControl.19652ddd76',
              'Resolve Conflicts With AI'
            )}
            description={t(
              'auto.components.right.sidebar.SourceControl.901140f47d',
              'Review and edit the full command input before starting an agent.'
            )}
            baseCommandInput={resolveConflictsPrompt}
            worktreeId={worktreeId}
            groupId={groupId}
            connectionId={connectionId}
            repoId={repoId}
            promptDelivery="submit-after-ready"
            launchPlatform={launchPlatform}
            launchSource="conflict_resolution"
            savedAgentId={savedResolveConflictsAgentId}
            savedCommandInputTemplate={savedResolveConflictsCommandInputTemplate}
            savedAgentArgs={savedResolveConflictsAgentArgs}
            onSaveAgentDefault={onSaveAgentDefault}
            onOpenSettings={onOpenSourceControlAiSettings}
            {...resolveConflictsEditor}
            onLaunched={(backgroundWorkspaceId) =>
              !backgroundWorkspaceId &&
              toast.success(
                t(
                  'auto.components.right.sidebar.SourceControl.e48caaf0dd',
                  'Started an AI agent for the conflicts.'
                )
              )
            }
          />
        </Suspense>
      ) : null}
      {sourceControlAiActionsVisible && commitGenerationDialogOpen ? (
        <Suspense fallback={null}>
          <SourceControlTextGenerationDialog
            open
            onOpenChange={onCommitGenerationDialogOpenChange}
            actionId="commitMessage"
            title={t(
              'auto.components.right.sidebar.SourceControl.6b122529d4',
              'Generate Commit Message'
            )}
            description={t(
              'auto.components.right.sidebar.SourceControl.f4c766f1ca',
              'Choose the agent and command template for this run.'
            )}
            generateLabel={t('auto.components.right.sidebar.SourceControl.aee92f8684', 'Generate')}
            settings={settings}
            repo={repo}
            discoveryHostKey={discoveryHostKey}
            linkedIssue={linkedIssue}
            onGenerate={onGenerateCommitMessage}
            onSaveDefaults={onSaveCommitMessageDefaults}
          />
        </Suspense>
      ) : null}
      {sourceControlAiActionsVisible && pullRequestGenerationDialogOpen ? (
        <Suspense fallback={null}>
          <SourceControlTextGenerationDialog
            open
            onOpenChange={onPullRequestGenerationDialogOpenChange}
            actionId="pullRequest"
            title={t(
              'auto.components.right.sidebar.SourceControl.1a6a6e0bc5',
              'Generate Hosted Review Details'
            )}
            description={t(
              'auto.components.right.sidebar.SourceControl.f4c766f1ca',
              'Choose the agent and command template for this run.'
            )}
            generateLabel={t('auto.components.right.sidebar.SourceControl.aee92f8684', 'Generate')}
            settings={settings}
            repo={repo}
            discoveryHostKey={discoveryHostKey}
            linkedIssue={linkedIssue}
            onGenerate={onGeneratePullRequestFields}
            onSaveDefaults={onSavePullRequestDefaults}
          />
        </Suspense>
      ) : null}
    </>
  )
}
