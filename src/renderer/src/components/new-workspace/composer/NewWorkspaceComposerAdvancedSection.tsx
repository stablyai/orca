import React, { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { WorkspaceSetupSection } from '../setup/WorkspaceSetupSection'
import { selectWorkspaceSetupCopy } from '../setup/workspace-setup-section-model'
import {
  getComposerWorkspaceSetupLabels,
  getComposerSetupStartupLabel
} from '../setup/workspace-setup-composer-copy'
import { useFieldError } from '@/components/ui/field-error'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import { TEXT_CONTROL_PASTE_DIRECT_MAX_BYTES } from '@/lib/text-input/paste/text-control-paste-model'
import {
  measureTextControlPasteByteLength,
  pasteTextIntoTextControl,
  shouldHandleTextControlPaste
} from '@/lib/text-input/paste/text-control-paste'
import { useTranslate } from '@/i18n/use-translate'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { SparsePresetDraftState } from '@/components/sparse/SparseCheckoutPresetSelect'
import type { SparsePresetDraft } from '@/components/sparse/SparseCheckoutPresetDraftForm'
import { ComposerAdvancedBranchRow } from './ComposerAdvancedBranchRow'
import {
  PROPERTY_INPUT_CLASS,
  PROPERTY_KEY_CLASS,
  PROPERTY_ROW_CLASS
} from './composer-property-row-classes'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

const LazySparseCheckoutPresetSelect = lazyWithRetry(
  () => import('@/components/sparse/SparseCheckoutPresetSelect'),
  { reloadKey: 'sparse-checkout-preset-select' }
)

const LazyComposerParentWorktreePicker = lazyWithRetry(
  () =>
    import('../branch-selection/ComposerParentWorktreePicker').then((module) => ({
      default: module.ComposerParentWorktreePicker
    })),
  { reloadKey: 'composer-parent-worktree-picker' }
)

type NewWorkspaceComposerAdvancedSectionProps = Pick<
  NewWorkspaceComposerCardProps,
  | 'advancedOpen'
  | 'setupChoiceRevealRequest'
  | 'onSetupChoiceRevealed'
  | 'smartNameSelection'
  | 'name'
  | 'onNameValueChange'
  | 'selectedRepoIsGit'
  | 'branchesEnabled'
  | 'canReuseSelectedBranch'
  | 'branchNameOverride'
  | 'onBranchNameOverrideChange'
  | 'parentWorktreeId'
  | 'onParentWorktreeIdChange'
  | 'selectedRepoExecutionHostId'
  | 'selectedRepoProjectId'
  | 'activeFolderWorkspaceId'
  | 'note'
  | 'onNoteChange'
  | 'setupControlsEnabled'
  | 'setupConfig'
  | 'setupFailure'
  | 'requiresExplicitSetupChoice'
  | 'resolvedSetupDecision'
  | 'onSetupDecisionChange'
  | 'setupAgentStartupPolicy'
  | 'onSetupAgentStartupPolicyChange'
  | 'setupDecision'
  | 'shouldWaitForSetupCheck'
  | 'sparseControlsEnabled'
  | 'repoId'
  | 'sparsePresets'
  | 'sparseSelectedPresetId'
  | 'sparseSelectedPresetName'
  | 'onSparseSelectPreset'
  | 'canUseSparseCheckout'
> & {
  sparseDraftState?: SparsePresetDraftState
  ownsSparseSave: (draft: SparsePresetDraft, selected: string | null, savedId?: string) => boolean
  sparseDraft: SparsePresetDraft | null
  onSparseDraftChange: (draft: SparsePresetDraft | null) => void
  onSparseDraftStateChange: (state: SparsePresetDraftState) => void
  branchNameInputId: string
  showSetupAgentStartupPolicy: boolean
  /** The start page's Options popover, which opens and closes around every row at once. */
  flat?: boolean
}

// oxlint-disable-next-line complexity -- each branch shows one optional field of the same form.
export function NewWorkspaceComposerAdvancedSection({
  advancedOpen: sectionOpen,
  setupChoiceRevealRequest,
  onSetupChoiceRevealed,
  sparseDraftState = 'idle',
  sparseDraft,
  ownsSparseSave,
  onSparseDraftChange,
  onSparseDraftStateChange,
  smartNameSelection,
  name,
  onNameValueChange,
  selectedRepoIsGit,
  branchesEnabled = true,
  canReuseSelectedBranch,
  branchNameInputId,
  branchNameOverride,
  onBranchNameOverrideChange,
  parentWorktreeId = null,
  onParentWorktreeIdChange,
  selectedRepoExecutionHostId,
  selectedRepoProjectId,
  activeFolderWorkspaceId = null,
  note,
  onNoteChange,
  setupControlsEnabled = true,
  setupConfig,
  setupFailure = null,
  requiresExplicitSetupChoice,
  resolvedSetupDecision,
  onSetupDecisionChange,
  showSetupAgentStartupPolicy,
  setupAgentStartupPolicy,
  onSetupAgentStartupPolicyChange,
  setupDecision,
  shouldWaitForSetupCheck,
  sparseControlsEnabled = true,
  repoId,
  sparsePresets,
  sparseSelectedPresetId,
  sparseSelectedPresetName,
  onSparseSelectPreset,
  canUseSparseCheckout,
  flat = false
}: NewWorkspaceComposerAdvancedSectionProps): React.JSX.Element {
  const t = useTranslate()
  const advancedOpen = flat || sectionOpen
  const hasOpenedAdvanced = useLatchedOpen(advancedOpen)
  const nameInputId = useId()
  const noteInputId = useId()
  const nestUnderLabelId = useId()
  const checkoutLabelId = useId()
  const hasMoreValues = Boolean(parentWorktreeId || note.trim() || sparseSelectedPresetId)
  const [moreOpen, setMoreOpen] = useState(hasMoreValues)
  const [prevHasMoreValues, setPrevHasMoreValues] = useState(hasMoreValues)
  // Auto-open More options when a non-default value arrives after mount (e.g., PR/MR note autofill) so hidden values do not submit unseen.
  if (hasMoreValues && !prevHasMoreValues) {
    setPrevHasMoreValues(true)
    setMoreOpen(true)
  } else if (!hasMoreValues && prevHasMoreValues) {
    setPrevHasMoreValues(false)
  }

  const [paste, setPaste] = useState<{ note: string; tooLarge: boolean } | null>(null)
  if (paste && paste.note !== note) {
    setPaste(null)
  }
  const pasteTooLarge = paste?.note === note && paste.tooLarge
  const noteError = useFieldError(
    pasteTooLarge &&
      t(
        'auto.components.NewWorkspaceComposerCard.notePasteTooLarge',
        'Paste is too large for the note field.'
      )
  )
  const handleNotePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const text = event.clipboardData.getData('text/plain')
    const measurement = measureTextControlPasteByteLength(text, {
      stopAfterBytes: TEXT_CONTROL_PASTE_DIRECT_MAX_BYTES
    })
    if (
      !measurement.exceededLimit &&
      !shouldHandleTextControlPaste(text, {
        measuredByteLength: measurement.byteLength
      })
    ) {
      setPaste(null)
      return
    }

    event.preventDefault()
    event.stopPropagation()
    const textarea = event.currentTarget
    const attempt = { note, tooLarge: false }
    setPaste(attempt)
    void pasteTextIntoTextControl(textarea, text, {
      source: 'clipboard',
      canContinue: (target) => target.ownerDocument.activeElement === target
    })
      .then((result) => {
        const tooLarge = result.status === 'rejected' && result.reason === 'too-large'
        const resultState = tooLarge ? { note, tooLarge } : null
        setPaste((current) => (current === attempt ? resultState : current))
      })
      .catch(() => setPaste((current) => (current === attempt ? null : current)))
  }

  const sparseEditorActive = sparseDraftState !== 'idle'
  const branchEditable = selectedRepoIsGit && branchesEnabled && !canReuseSelectedBranch
  const showSetupRow = setupControlsEnabled && Boolean(setupConfig)
  const showNestUnderRow = selectedRepoIsGit && branchesEnabled && Boolean(onParentWorktreeIdChange)
  const showCheckoutRow = sparseControlsEnabled && selectedRepoIsGit
  // Folder and group targets only have Note below the fold, so a toggle would just add a click.
  const showMoreToggle =
    !flat &&
    (Boolean(smartNameSelection) || branchEditable || showSetupRow) &&
    (showNestUnderRow || showCheckoutRow)
  const moreExpanded = moreOpen || !showMoreToggle
  const hasOpenedMore = useLatchedOpen(advancedOpen && moreExpanded)

  return (
    <div
      className={cn(
        'grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none',
        flat || (advancedOpen && sparseEditorActive) ? 'overflow-visible' : 'overflow-hidden',
        !advancedOpen && '!mt-2',
        advancedOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
      )}
      aria-hidden={!advancedOpen}
      inert={!advancedOpen}
    >
      <div className="min-h-0">
        <div
          className={cn(
            '@container flex flex-col gap-2 pt-0.5 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none',
            flat && !sparseEditorActive ? 'pb-0.5' : 'pb-2',
            advancedOpen
              ? 'translate-y-0 opacity-100 delay-200'
              : '-translate-y-1 opacity-0 delay-0'
          )}
        >
          <div className={cn('flex flex-col', !flat && 'border-t border-border')}>
            {smartNameSelection ? (
              <div className={PROPERTY_ROW_CLASS}>
                <label htmlFor={nameInputId} className={PROPERTY_KEY_CLASS}>
                  {t('auto.components.NewWorkspaceComposerCard.2688050e4b', 'Name')}
                </label>
                <div className="flex min-w-0 items-center">
                  <input
                    id={nameInputId}
                    type="text"
                    value={name}
                    onChange={(event) => onNameValueChange(event.target.value)}
                    placeholder={t(
                      'auto.components.NewWorkspaceComposerCard.0ee17638fe',
                      'Workspace name'
                    )}
                    className={PROPERTY_INPUT_CLASS}
                  />
                </div>
              </div>
            ) : null}

            {branchEditable ? (
              <ComposerAdvancedBranchRow
                inputId={branchNameInputId}
                sourceKind={smartNameSelection?.kind}
                value={branchNameOverride}
                onValueChange={onBranchNameOverrideChange}
              />
            ) : null}

            {showSetupRow && setupConfig ? (
              <WorkspaceSetupSection
                layout="compact"
                setupConfig={setupConfig}
                setupFailure={setupFailure}
                copy={selectWorkspaceSetupCopy(setupConfig, getComposerWorkspaceSetupLabels(t))}
                requiresExplicitSetupChoice={requiresExplicitSetupChoice}
                revealRequest={setupChoiceRevealRequest}
                onRevealed={onSetupChoiceRevealed}
                resolvedSetupDecision={resolvedSetupDecision}
                setupDecision={setupDecision}
                onSetupDecisionChange={onSetupDecisionChange}
                shouldWaitForSetupCheck={shouldWaitForSetupCheck}
                startupPolicy={
                  showSetupAgentStartupPolicy
                    ? {
                        value: setupAgentStartupPolicy,
                        onChange: onSetupAgentStartupPolicyChange,
                        label: getComposerSetupStartupLabel(t)
                      }
                    : undefined
                }
              />
            ) : null}

            <Collapse open={moreExpanded} keepMounted overflowVisibleWhenOpen={sparseEditorActive}>
              <div className={cn('flex flex-col', flat && '[&>:last-child]:border-b-0')}>
                {hasOpenedMore ? (
                  <>
                    {hasOpenedAdvanced && showNestUnderRow && onParentWorktreeIdChange ? (
                      <div className={PROPERTY_ROW_CLASS}>
                        <span id={nestUnderLabelId} className={PROPERTY_KEY_CLASS}>
                          {t(
                            'auto.components.ComposerParentWorktreePicker.nestUnder',
                            'Nest under'
                          )}
                        </span>
                        <div className="flex min-w-0 items-center">
                          <React.Suspense
                            fallback={<div className="h-7 w-full" aria-hidden="true" />}
                          >
                            <LazyComposerParentWorktreePicker
                              repoId={repoId}
                              executionHostId={selectedRepoExecutionHostId}
                              projectId={selectedRepoProjectId}
                              value={parentWorktreeId}
                              onChange={onParentWorktreeIdChange}
                              activeFolderWorkspaceId={activeFolderWorkspaceId}
                              disabled={!advancedOpen || !moreExpanded}
                              labelId={nestUnderLabelId}
                              compact
                            />
                          </React.Suspense>
                        </div>
                      </div>
                    ) : null}

                    <div className={PROPERTY_ROW_CLASS}>
                      <label
                        htmlFor={noteInputId}
                        className={cn(PROPERTY_KEY_CLASS, pasteTooLarge && 'self-start pt-1.5')}
                      >
                        {t('auto.components.NewWorkspaceComposerCard.f8728aa4f9', 'Note')}
                      </label>
                      <div className="flex min-w-0 flex-col gap-1">
                        <textarea
                          {...noteError.props}
                          id={noteInputId}
                          value={note}
                          onChange={(event) => onNoteChange(event.target.value)}
                          onPaste={handleNotePaste}
                          placeholder={t(
                            'auto.components.NewWorkspaceComposerCard.addNote',
                            'Add note'
                          )}
                          rows={1}
                          className={cn(
                            PROPERTY_INPUT_CLASS,
                            'h-auto min-h-7 max-h-28 resize-none overflow-y-auto py-1 leading-5 scrollbar-sleek [field-sizing:content] aria-invalid:border-destructive aria-invalid:focus-visible:border-destructive'
                          )}
                        />
                        {noteError.hint}
                      </div>
                    </div>

                    {hasOpenedAdvanced && showCheckoutRow ? (
                      <div
                        className={cn(
                          PROPERTY_ROW_CLASS,
                          sparseEditorActive && 'block space-y-2 py-2'
                        )}
                      >
                        <span id={checkoutLabelId} className={PROPERTY_KEY_CLASS}>
                          {t('auto.components.NewWorkspaceComposerCard.checkout', 'Checkout')}
                        </span>
                        <div className="flex min-w-0 flex-col">
                          <React.Suspense
                            fallback={<div className="h-7 w-full" aria-hidden="true" />}
                          >
                            <LazySparseCheckoutPresetSelect
                              key={`${repoId}:${selectedRepoExecutionHostId ?? ''}`}
                              repoId={repoId}
                              hostId={selectedRepoExecutionHostId ?? LOCAL_EXECUTION_HOST_ID}
                              ownsSparseSave={ownsSparseSave}
                              draft={sparseDraft}
                              onDraftChange={onSparseDraftChange}
                              onDraftStateChange={onSparseDraftStateChange}
                              presets={sparsePresets}
                              selectedPresetId={sparseSelectedPresetId}
                              selectedPresetName={sparseSelectedPresetName}
                              onSelectPreset={onSparseSelectPreset}
                              disabled={!canUseSparseCheckout}
                              labelId={checkoutLabelId}
                              compact
                            />
                          </React.Suspense>
                        </div>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            </Collapse>
          </div>

          <div className="flex items-center justify-between gap-2 empty:hidden">
            {showMoreToggle ? (
              <button
                type="button"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((open) => !open)}
                className="-ml-1 inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11.5px] font-medium text-muted-foreground transition-colors outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <span>
                  {moreOpen
                    ? t('auto.components.NewWorkspaceComposerCard.fewerOptions', 'Fewer options')
                    : t('auto.components.NewWorkspaceComposerCard.moreOptions', 'More options')}
                </span>
                <ChevronDown
                  className={cn(
                    'size-3 shrink-0 transition-transform motion-reduce:transition-none',
                    moreOpen && 'rotate-180'
                  )}
                />
              </button>
            ) : null}
            {sparseDraftState === 'unsaved' ? (
              <span className="text-xs text-muted-foreground">
                {t('auto.components.NewWorkspaceComposerCard.unsavedChanges', 'Unsaved changes')}
              </span>
            ) : sparseDraftState === 'editing' ? (
              <span className="text-xs text-muted-foreground">
                {t('auto.components.NewWorkspaceComposerCard.editingPreset', 'Editing preset')}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}
