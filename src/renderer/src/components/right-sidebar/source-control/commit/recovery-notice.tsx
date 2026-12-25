import React, { useCallback, useMemo, useState } from 'react'
import { TriangleAlert, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { readSourceControlLaunchRecipeAgentId } from '../../../../../../shared/source-control/ai/source-control-launch-agent-selection'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'
import { SourceControlFixSplitButton } from '../panel/source-control-fix-split-button'

export type SourceControlRecoveryKind = 'commit' | 'push'

type ErrorMessage = {
  id: string
  title: string
  detailsTitle: string
  summary: string
  detailText: string
  hasDetails: boolean
  kindLabel: string | null
}

type SourceControlRecoveryNoticeProps = ErrorMessage & {
  recoveryKind: SourceControlRecoveryKind
  prompt: string | null
  worktreeId: string | null
  groupId: string | null
  connectionId?: string | null
  repoId?: string | null
  launchPlatform?: NodeJS.Platform
  sourceControlAiActionsVisible: boolean
  isLaunching: boolean
  recipe?: SourceControlActionRecipe
  onSaveLaunchActionDefault?: (
    target: SourceControlAiWriteTarget,
    actionId: SourceControlLaunchActionId,
    recipe: SourceControlActionRecipe
  ) => void | Promise<void>
  onOpenSourceControlAiSettings?: () => void
  onFixWithAI: (promptOverride?: string) => Promise<boolean> | boolean
}

type RecoveryDialogState = {
  worktreeKey: string
  open: boolean
}

function getRecoveryDialogKey(
  recoveryKind: SourceControlRecoveryKind,
  worktreeId: string | null | undefined
): string {
  return `${recoveryKind}:${worktreeId ?? 'no-worktree'}`
}

function shouldShowRecoveryDialog(
  state: RecoveryDialogState,
  worktreeKey: string,
  hasDetails: boolean
): boolean {
  return hasDetails && state.open && state.worktreeKey === worktreeKey
}

function getRecoveryActionId(recoveryKind: SourceControlRecoveryKind): SourceControlLaunchActionId {
  return recoveryKind === 'push' ? 'fixPushFailure' : 'fixCommitFailure'
}

function useRecoveryCopy(recoveryKind: SourceControlRecoveryKind): {
  inlineFixLabel: string
  dialogFixLabel: string
  defaultAgentTitle: string
  fixAriaLabel: string
  chooseAgentTitle: string
  chooseAgentAriaLabel: string
  contextUnavailable: string
  launchDialogTitle: string
  dialogDescription: string
} {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  return useMemo(() => {
    if (recoveryKind === 'push') {
      return {
        inlineFixLabel: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.60bd988f0b',
          'AI Fix'
        ),
        dialogFixLabel: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.834cb3f23d',
          'Fix with AI'
        ),
        defaultAgentTitle: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.4b37ae99b0',
          'Start the default AI agent to fix this push failure'
        ),
        fixAriaLabel: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.30b8d4f181',
          'Fix push failure with AI'
        ),
        chooseAgentTitle: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.dd43c47089',
          'Choose an agent for this push failure'
        ),
        chooseAgentAriaLabel: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.ec7bfced55',
          'Choose agent to fix push failure'
        ),
        contextUnavailable: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.9e5ccd00aa',
          'Push failure context unavailable'
        ),
        launchDialogTitle: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.054ead86b1',
          'Fix Push Failure With AI'
        ),
        dialogDescription: t(
          'auto.components.right.sidebar.SourceControl.pushRecovery.15b7f210d7',
          'Choose the agent and edit the full command input before launch.'
        )
      }
    }

    return {
      inlineFixLabel: t('auto.components.right.sidebar.SourceControl.60bd988f0b', 'AI Fix'),
      dialogFixLabel: t('auto.components.right.sidebar.SourceControl.834cb3f23d', 'Fix with AI'),
      defaultAgentTitle: t(
        'auto.components.right.sidebar.SourceControl.4b37ae99b0',
        'Start the default AI agent to fix this commit failure'
      ),
      fixAriaLabel: t(
        'auto.components.right.sidebar.SourceControl.30b8d4f181',
        'Fix commit failure with AI'
      ),
      chooseAgentTitle: t(
        'auto.components.right.sidebar.SourceControl.dd43c47089',
        'Choose an agent for this commit failure'
      ),
      chooseAgentAriaLabel: t(
        'auto.components.right.sidebar.SourceControl.ec7bfced55',
        'Choose agent to fix commit failure'
      ),
      contextUnavailable: t(
        'auto.components.right.sidebar.SourceControl.9e5ccd00aa',
        'Commit failure context unavailable'
      ),
      launchDialogTitle: t(
        'auto.components.right.sidebar.SourceControl.054ead86b1',
        'Fix Commit Failure With AI'
      ),
      dialogDescription: t(
        'auto.components.right.sidebar.SourceControl.15b7f210d7',
        'Choose the agent and edit the full command input before launch.'
      )
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
  }, [recoveryKind, languageRevision, t])
}

export function SourceControlRecoveryNotice({
  id,
  recoveryKind,
  title,
  detailsTitle,
  summary,
  detailText,
  hasDetails,
  kindLabel,
  prompt,
  worktreeId,
  groupId,
  connectionId,
  repoId,
  launchPlatform,
  sourceControlAiActionsVisible,
  isLaunching,
  recipe,
  onSaveLaunchActionDefault,
  onOpenSourceControlAiSettings,
  onFixWithAI
}: SourceControlRecoveryNoticeProps): React.JSX.Element {
  const worktreeKey = getRecoveryDialogKey(recoveryKind, worktreeId)
  const [dialogState, setDialogState] = useState<RecoveryDialogState>({
    worktreeKey,
    open: false
  })
  // Close on switch or lost details during render so returning cannot reopen a stale dialog.
  if (dialogState.worktreeKey !== worktreeKey || (!hasDetails && dialogState.open)) {
    setDialogState({ worktreeKey, open: false })
  }
  const dialogOpen = shouldShowRecoveryDialog(dialogState, worktreeKey, hasDetails)
  const setDialogOpen = useCallback(
    (open: boolean) => {
      setDialogState({ worktreeKey, open })
    },
    [worktreeKey]
  )
  const copy = useRecoveryCopy(recoveryKind)
  const actionId = getRecoveryActionId(recoveryKind)
  const handleFixWithAI = useCallback(
    async (promptOverride?: string): Promise<boolean> => {
      const launched = await onFixWithAI(promptOverride)
      if (launched) {
        setDialogOpen(false)
      }
      return launched
    },
    [onFixWithAI, setDialogOpen]
  )
  const handlePromptDelivered = useCallback(() => {
    setDialogOpen(false)
  }, [setDialogOpen])

  const splitButtonProps = {
    actionId,
    dialogTitle: copy.launchDialogTitle,
    dialogDescription: copy.dialogDescription,
    launchSource: 'source_control_recovery' as const,
    contextUnavailableLabel: copy.contextUnavailable,
    primaryTitle: copy.defaultAgentTitle,
    primaryAriaLabel: copy.fixAriaLabel,
    chevronTitle: copy.chooseAgentTitle,
    chevronAriaLabel: copy.chooseAgentAriaLabel,
    worktreeId,
    groupId,
    connectionId,
    repoId,
    launchPlatform,
    prompt,
    isLaunching,
    savedAgentId: readSourceControlLaunchRecipeAgentId(recipe),
    savedCommandInputTemplate: recipe?.commandInputTemplate ?? null,
    savedAgentArgs: recipe?.agentArgs ?? null,
    onSaveAgentDefault: onSaveLaunchActionDefault,
    onOpenSettings: onOpenSourceControlAiSettings,
    onFixWithDefaultAgent: handleFixWithAI,
    onPromptDelivered: handlePromptDelivered
  }

  return (
    <SourceControlErrorCard
      key={worktreeKey}
      id={id}
      title={title}
      detailsTitle={detailsTitle}
      summary={summary}
      detailText={detailText}
      hasDetails={hasDetails}
      kindLabel={kindLabel}
      open={dialogOpen}
      onOpenChange={setDialogOpen}
      inlineAction={
        sourceControlAiActionsVisible ? (
          <SourceControlFixSplitButton
            {...splitButtonProps}
            label={copy.inlineFixLabel}
            variant="secondary"
            size="xs"
            iconClassName="size-3"
          />
        ) : null
      }
      dialogAction={
        sourceControlAiActionsVisible ? (
          <SourceControlFixSplitButton
            {...splitButtonProps}
            label={copy.dialogFixLabel}
            variant="default"
            size="sm"
            iconClassName="size-4"
          />
        ) : null
      }
    />
  )
}

export function SourceControlErrorCard({
  id,
  title,
  detailsTitle,
  summary,
  detailText,
  hasDetails,
  kindLabel,
  inlineAction,
  dialogAction,
  onDismiss,
  open,
  onOpenChange
}: ErrorMessage & {
  inlineAction?: React.ReactNode
  dialogAction?: React.ReactNode
  onDismiss?: () => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <div
        id={id}
        role="alert"
        aria-live="polite"
        className="mt-2 min-w-0 overflow-hidden rounded-lg border border-destructive/20 bg-card text-card-foreground shadow-xs"
      >
        <div className="h-0.5 bg-destructive/70" aria-hidden="true" />
        <div className="grid min-w-0 gap-2 px-2.5 py-2.5">
          <div className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] gap-1.5">
            <span className="mt-px inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <TriangleAlert className="size-3" aria-hidden="true" />
            </span>
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="text-xs font-semibold text-foreground">{title}</span>
              {kindLabel ? (
                <span className="shrink-0 rounded-full bg-destructive/10 px-1.5 py-px text-[10px] leading-4 font-semibold text-destructive">
                  {kindLabel}
                </span>
              ) : null}
              {onDismiss ? (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  className="ml-auto -my-1"
                  aria-label={t('terminal.paneTopBanner.dismiss', 'Dismiss')}
                  onClick={onDismiss}
                >
                  <X className="size-3.5" />
                </Button>
              ) : null}
            </div>
            <p className="col-start-2 mt-0.5 line-clamp-3 min-w-0 whitespace-pre-line font-mono text-2xs leading-4 break-words text-muted-foreground [overflow-wrap:anywhere]">
              {summary}
            </p>
          </div>
          <div className="ml-[1.375rem] flex min-w-0 flex-wrap items-center gap-1.5">
            {inlineAction}
            {hasDetails ? (
              <DialogTrigger asChild>
                <Button type="button" variant="outline-strong" size="xs">
                  {t(
                    'auto.components.right.sidebar.SourceControl.pushRecovery.03d238218c',
                    'Details'
                  )}
                </Button>
              </DialogTrigger>
            ) : null}
          </div>
        </div>
      </div>
      {hasDetails ? (
        <DialogContent className="flex max-h-[85vh] min-h-0 flex-col sm:max-w-2xl">
          <DialogHeader className="shrink-0">
            <DialogTitle>{detailsTitle}</DialogTitle>
            <DialogDescription>
              <span className="line-clamp-2 whitespace-pre-line [overflow-wrap:anywhere]">
                {summary}
              </span>
            </DialogDescription>
          </DialogHeader>
          <pre className="min-h-0 max-h-[60vh] overflow-auto [overflow-wrap:anywhere] rounded-md border border-border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap text-foreground scrollbar-sleek">
            {detailText}
          </pre>
          <DialogFooter className="shrink-0">
            {dialogAction}
            <DialogClose asChild>
              <Button type="button" variant="outline" size="sm">
                {t('auto.components.right.sidebar.SourceControl.pushRecovery.783a808870', 'Close')}
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
