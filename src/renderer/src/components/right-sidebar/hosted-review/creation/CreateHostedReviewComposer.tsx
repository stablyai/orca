import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import { useState } from 'react'
import {
  ChevronDown,
  GitMerge,
  GitPullRequestArrow,
  RefreshCw,
  Sparkles,
  Square
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { useTranslate } from '@/i18n/use-translate'
import {
  hostedReviewProviderSupportsDraft,
  type HostedReviewProvider
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  hostedReviewBaseLabel,
  hostedReviewBaseMatchesHead,
  normalizeHostedReviewHeadRef
} from '../../../../../../shared/source-control/hosted-review/hosted-review-refs'
import type { HostedReviewStackParent } from '../provider-actions/useHostedReviewStackParent'
import type {
  DropdownActionKind,
  DropdownEntry
} from '../../../../../../shared/source-control/dropdown/source-control-dropdown-item-types'
import { CreateHostedReviewComposerFields } from './CreateHostedReviewComposerFields'
import { CreateHostedReviewComposerHeading } from './CreateHostedReviewComposerHeading'
import { getCreateButtonLabel } from './create-hosted-review-button-label'
import {
  RIGHT_SIDEBAR_MORPHING_PRIMARY_BUTTON_CLASS,
  RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS,
  RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS
} from '../../right-sidebar-primary-action-layout'

const EMPTY_DROPDOWN_ITEMS: DropdownEntry[] = []

export type CreateHostedReviewComposerPrimaryAction = {
  disabled: boolean
  title: string
}

export type CreateHostedReviewComposerProps = {
  imageUpload?: GitHubImageIntake
  imageUploadPending?: boolean
  className?: string
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  provider: HostedReviewProvider
  branch: string
  base: string
  setBase: (value: string) => void
  repoDefaultBase: string | null
  title: string
  setTitle: (value: string) => void
  body: string
  setBody: (value: string) => void
  draft: boolean
  setDraft: (value: boolean) => void
  stackedCreationSupported: boolean
  stackParentReview: HostedReviewStackParent | null
  baseQuery: string
  setBaseQuery: (value: string) => void
  baseResults: string[]
  setBaseResults: (value: string[]) => void
  baseSearchPending: boolean
  baseSearchError: string | null
  aiGenerationEnabled: boolean
  generating: boolean
  generateDisabled: boolean
  generateDisabledReason?: string
  generateError: string | null
  createError: string | null
  isCreating: boolean
  pushBeforeCreate?: boolean
  primaryAction: CreateHostedReviewComposerPrimaryAction
  dropdownItems?: DropdownEntry[]
  onGenerate: () => void
  onCancelGenerate: () => void
  onPrimaryAction: (stacked: boolean) => void
  onDropdownAction?: (kind: DropdownActionKind) => void
}

export function CreateHostedReviewComposer({
  imageUpload,
  imageUploadPending,
  className,
  collapsed = false,
  onCollapsedChange,
  provider,
  branch,
  base,
  setBase,
  repoDefaultBase,
  title,
  setTitle,
  body,
  setBody,
  draft,
  setDraft,
  stackedCreationSupported,
  stackParentReview,
  baseQuery,
  setBaseQuery,
  baseResults,
  setBaseResults,
  baseSearchPending,
  baseSearchError,
  aiGenerationEnabled,
  generating,
  generateDisabled,
  generateDisabledReason,
  generateError,
  createError,
  isCreating,
  pushBeforeCreate = false,
  primaryAction,
  dropdownItems,
  onGenerate,
  onCancelGenerate,
  onPrimaryAction,
  onDropdownAction
}: CreateHostedReviewComposerProps): React.JSX.Element {
  const t = useTranslate()
  const copy = localizedHostedReviewCopy(resolveSupportedHostedReviewCopyProvider(provider), t)
  // Providers without draft reviews must not carry a stale draft flag into submit.
  const supportsDraft = hostedReviewProviderSupportsDraft(provider)
  const effectiveDraft = supportsDraft && draft
  const ReviewIcon = provider === 'gitlab' ? GitMerge : GitPullRequestArrow
  const stackedModeAvailable = provider === 'github' && stackedCreationSupported
  const normalizedBase = hostedReviewBaseLabel(base)
  const stackSelectionKey = stackParentReview
    ? `${normalizedBase}:${stackParentReview.number}`
    : null
  const [stackSelection, setStackSelection] = useState({ key: '', enabled: false })
  const effectiveStacked =
    stackedModeAvailable &&
    stackSelectionKey !== null &&
    stackSelection.key === stackSelectionKey &&
    stackSelection.enabled
  const setStacked = (enabled: boolean): void => {
    setStackSelection({ key: stackSelectionKey ?? '', enabled })
  }
  const strippedBranch = normalizeHostedReviewHeadRef(branch)
  const baseSameAsBranch = hostedReviewBaseMatchesHead(base, branch)
  const createDisabled =
    imageUploadPending ||
    primaryAction.disabled ||
    generating ||
    title.trim().length === 0 ||
    normalizedBase.trim().length === 0 ||
    baseSameAsBranch
  // Explain disabled submission instead of leaving a silent gray button.
  let createDisabledReason: string | undefined
  if (generating) {
    createDisabledReason = t(
      'auto.components.right.sidebar.SourceControl.318e2a7f88',
      'Wait for AI generation to finish.'
    )
  } else if (title.trim().length === 0) {
    createDisabledReason = t(
      'auto.components.right.sidebar.SourceControl.f3a8b2c1d0e5',
      'Enter a {{value0}} title.',
      { value0: copy.reviewLabel }
    )
  } else if (normalizedBase.trim().length === 0) {
    createDisabledReason = t(
      'auto.components.right.sidebar.SourceControl.f76307c1f7',
      'Choose a base branch.'
    )
  } else if (baseSameAsBranch) {
    createDisabledReason = t(
      'auto.components.right.sidebar.SourceControl.4f76c0a9de',
      'Base branch must differ from the head branch.'
    )
  }

  // Lock fields during generation to preserve the untouched revisions required for safe hydration.
  const fieldsLocked = generating
  // Generate-before-create holds isCreating through generation; show Creating only once the request runs.
  const showCreatingProgress = isCreating && !generating
  const generateDetailsLabel = t(
    'auto.components.right.sidebar.SourceControl.02d8c04339',
    'Generate {{value0}} details with AI',
    { value0: copy.reviewLabel }
  )
  const stopGeneratingDetailsLabel = t(
    'auto.components.right.sidebar.SourceControl.b355e740b2',
    'Stop generating {{value0}} details',
    { value0: copy.reviewLabel }
  )
  const generateTooltipLabel = generating
    ? stopGeneratingDetailsLabel
    : (generateDisabledReason ?? generateDetailsLabel)
  const generateButton = generating ? (
    // The field skeletons carry progress, so Stop stays quiet instead of adding a second spinner.
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={() => onCancelGenerate()}
      className="text-[11px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
      aria-label={stopGeneratingDetailsLabel}
    >
      <Square className="size-2.5 fill-current" />
      <span>
        {t(
          'auto.components.right.sidebar.CreateHostedReviewComposer.stopGeneratingDetails',
          'Stop'
        )}
      </span>
    </Button>
  ) : (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={generateDisabled}
      onClick={() => {
        onCollapsedChange?.(false)
        onGenerate()
      }}
      className="text-[11px] disabled:hover:bg-background"
      aria-label={generateDetailsLabel}
    >
      <Sparkles className="size-3" />
      {t('auto.components.right.sidebar.SourceControl.aee92f8684', 'Generate')}
    </Button>
  )
  const effectiveDropdownItems = dropdownItems ?? EMPTY_DROPDOWN_ITEMS
  const showDropdown = effectiveDropdownItems.length > 0 && onDropdownAction

  const primaryLabel = getCreateButtonLabel(
    {
      isCreating: showCreatingProgress,
      pushBeforeCreate,
      draft: effectiveDraft,
      stacked: effectiveStacked,
      shortLabel: copy.shortLabel
    },
    t
  )
  const collapsedProgress = generating
    ? t('auto.components.right.sidebar.SourceControl.9484270f45', 'Generating title & description…')
    : showCreatingProgress
      ? primaryLabel
      : imageUploadPending
        ? t('sourceControl.reviewComposer.uploading', 'Uploading images…')
        : null

  return (
    <Collapsible open={!collapsed} onOpenChange={(open) => onCollapsedChange?.(!open)} asChild>
      <div className={cn('space-y-3 px-3 pb-2', className)}>
        <CreateHostedReviewComposerHeading
          provider={provider}
          reviewLabel={onCollapsedChange ? copy.shortLabel : copy.reviewLabel}
          collapsed={collapsed}
          onCollapsedChange={onCollapsedChange}
          progress={collapsedProgress}
          generateError={generateError}
          createError={createError}
          baseSearchError={baseSearchError}
        >
          {aiGenerationEnabled ? (
            <Tooltip>
              {!generating && generateDisabled ? (
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0 cursor-not-allowed">{generateButton}</span>
                </TooltipTrigger>
              ) : (
                <TooltipTrigger asChild>{generateButton}</TooltipTrigger>
              )}
              <TooltipContent side="left" sideOffset={6}>
                {generateTooltipLabel}
              </TooltipContent>
            </Tooltip>
          ) : null}
        </CreateHostedReviewComposerHeading>
        {/* Keep drafts and in-flight image intake mounted while reclaiming the sidebar space. */}
        <CollapsibleContent forceMount asChild>
          <div className="space-y-3 data-[state=closed]:hidden">
            <CreateHostedReviewComposerFields
              imageUpload={imageUpload}
              copy={copy}
              base={base}
              setBase={setBase}
              repoDefaultBase={repoDefaultBase}
              title={title}
              setTitle={setTitle}
              body={body}
              setBody={setBody}
              draft={draft}
              setDraft={setDraft}
              supportsDraft={supportsDraft}
              stacked={effectiveStacked}
              setStacked={setStacked}
              stackParentReview={stackedModeAvailable ? stackParentReview : null}
              baseQuery={baseQuery}
              setBaseQuery={setBaseQuery}
              baseResults={baseResults}
              setBaseResults={setBaseResults}
              baseSearchPending={baseSearchPending}
              baseSearchError={baseSearchError}
              generateError={generateError}
              createError={createError}
              fieldsLocked={fieldsLocked}
              generating={generating}
              normalizedBase={normalizedBase}
              strippedBranch={strippedBranch}
              baseSameAsBranch={baseSameAsBranch}
            />

            <div className={RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS}>
              <Button
                type="button"
                size="xs"
                disabled={createDisabled}
                onClick={() => onPrimaryAction(effectiveStacked)}
                className={cn(
                  'h-8 px-3 text-xs',
                  showDropdown && 'rounded-r-none',
                  RIGHT_SIDEBAR_MORPHING_PRIMARY_BUTTON_CLASS
                )}
                title={createDisabledReason ?? primaryAction.title}
              >
                {showCreatingProgress ? (
                  <RefreshCw className="size-3.5 animate-spin" />
                ) : (
                  <ReviewIcon className="size-3.5" />
                )}
                <span className={RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS}>{primaryLabel}</span>
              </Button>
              {showDropdown ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="xs"
                      className={cn(
                        'h-8 rounded-l-none border-l border-primary-foreground/20 px-1.5 shrink-0',
                        createDisabled && 'opacity-50'
                      )}
                      aria-label={t(
                        'auto.components.right.sidebar.SourceControl.c5e4175139',
                        'More {{value0}} and remote actions',
                        { value0: copy.reviewLabel }
                      )}
                      title={t(
                        'auto.components.right.sidebar.SourceControl.4d6e1fd7f3',
                        'More actions'
                      )}
                    >
                      <ChevronDown className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-[14rem]">
                    {effectiveDropdownItems.map((entry, index) =>
                      entry.kind === 'separator' ? (
                        <DropdownMenuSeparator key={`sep-${index}`} />
                      ) : (
                        <DropdownMenuItem
                          key={entry.kind}
                          disabled={entry.disabled}
                          title={entry.title}
                          variant={entry.variant}
                          onSelect={(event) => {
                            if (entry.disabled) {
                              event.preventDefault()
                              return
                            }
                            onDropdownAction(entry.kind)
                          }}
                        >
                          <span className="flex min-w-0 flex-col">
                            <span>{entry.label}</span>
                            {entry.hint ? (
                              <span className="truncate text-[10px] text-muted-foreground">
                                {entry.hint}
                              </span>
                            ) : null}
                          </span>
                        </DropdownMenuItem>
                      )
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  )
}
