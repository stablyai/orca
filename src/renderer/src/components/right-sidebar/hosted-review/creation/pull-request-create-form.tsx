import { useId, useRef, useState } from 'react'
import { ArrowRight, RefreshCw, Sparkles, Square, TriangleAlert } from 'lucide-react'
import { GitHubImageTextarea } from '@/components/github/GitHubImageTextarea'
import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  hostedReviewProviderSupportsDraft,
  type HostedReviewProvider
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  hostedReviewBaseLabel,
  hostedReviewBaseMatchesHead,
  normalizeHostedReviewHeadRef
} from '#shared/source-control/hosted-review/hosted-review-refs'
import type { HostedReviewStackParent } from '../provider-actions/useHostedReviewStackParent'
import { COMPOSER_TEXTAREA_CLASS } from './create-hosted-review-composer-field-class'
import { CreateHostedReviewFieldSkeleton } from './CreateHostedReviewFieldSkeleton'
import {
  PullRequestBaseBranchPicker,
  type PullRequestBaseBranchPickerProps
} from './pull-request-base-branch-picker'
import { PullRequestBranchName } from './pull-request-branch-name'
import { PullRequestCreateButton } from './pull-request-create-button'

// A base longer than this takes its own line in a narrow sidebar.
const LONGEST_INLINE_BASE = 14

function CreateError({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <p role="alert" className="mt-3 flex items-start gap-2">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  )
}

function GenerateButton({
  generating,
  disabled,
  disabledReason,
  onGenerate,
  onCancel
}: {
  generating: boolean
  disabled: boolean
  disabledReason?: string
  onGenerate: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const generateLabel = t(
    'auto.components.right.sidebar.PullRequestCreateForm.generate',
    'Generate title and description'
  )
  const label = generating
    ? t(
        'auto.components.right.sidebar.PullRequestCreateForm.stop',
        'Stop generating title and description'
      )
    : generateLabel
  const button = (
    <Button
      type="button"
      variant="outline"
      size="sidebar-field"
      disabled={disabled}
      onClick={generating ? onCancel : onGenerate}
      aria-label={label}
    >
      {generating ? (
        <>
          <Square className="size-2.5 fill-current" />
          {t(
            'auto.components.right.sidebar.CreateHostedReviewComposer.stopGeneratingDetails',
            'Stop'
          )}
        </>
      ) : (
        <>
          <Sparkles className="size-4" />
          <span className="hidden @min-[232px]:inline @min-[372px]:hidden">
            {t('auto.components.right.sidebar.SourceControl.aee92f8684', 'Generate')}
          </span>
          <span className="hidden @min-[372px]:inline">{generateLabel}</span>
        </>
      )}
    </Button>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? <span className="inline-flex shrink-0">{button}</span> : button}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {(disabled && disabledReason) || label}
      </TooltipContent>
    </Tooltip>
  )
}

function BranchRow({
  head,
  disabled,
  sameBase,
  reviewLabel,
  ...basePicker
}: PullRequestBaseBranchPickerProps & {
  head: string
  disabled: boolean
  sameBase: boolean
  reviewLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const longBase = hostedReviewBaseLabel(basePicker.base).length > LONGEST_INLINE_BASE
  return (
    <>
      <div
        className={cn(
          'mt-2 flex min-w-0 items-center gap-x-2 gap-y-1 text-muted-foreground',
          longBase && '@max-[340px]:flex-wrap'
        )}
      >
        <span className={cn('min-w-0', longBase && '@max-[340px]:w-full')} title={head}>
          <PullRequestBranchName name={head} />
        </span>
        <div
          className={cn(
            'flex max-w-[calc(50%+1.375rem)] shrink-0 items-center gap-2',
            longBase && '@max-[340px]:max-w-full'
          )}
        >
          <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
          <PullRequestBaseBranchPicker {...basePicker} disabled={disabled} invalid={sameBase} />
        </div>
      </div>
      {sameBase ? (
        <CreateError>
          {t(
            'auto.components.right.sidebar.SourceControl.ae743199cd',
            'Choose a different base branch before creating a {{value0}}.',
            { value0: reviewLabel }
          )}
        </CreateError>
      ) : null}
    </>
  )
}

function StackOption({
  parentNumber,
  stacked,
  disabled,
  onChange
}: {
  parentNumber: number
  stacked: boolean
  disabled: boolean
  onChange: (stacked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const stackId = useId()
  return (
    <div className="mt-4 flex items-start gap-1.5">
      <Checkbox
        id={stackId}
        checked={stacked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
        className="mt-0.5"
      />
      <Label
        htmlFor={stackId}
        variant="sidebar-field"
        className="min-w-0"
        title={t(
          'auto.components.right.sidebar.CreateHostedReviewComposerFields.ff81473a57',
          "Creates a GitHub Stack or extends the parent's existing stack."
        )}
      >
        {t(
          'auto.components.right.sidebar.CreateHostedReviewComposerFields.90cabf6cfc',
          'Stack this PR above #{{value0}}',
          { value0: parentNumber }
        )}
      </Label>
    </div>
  )
}

export type PullRequestCreateFormProps = PullRequestBaseBranchPickerProps & {
  imageUpload?: GitHubImageIntake
  imageUploadPending?: boolean
  provider: HostedReviewProvider
  branch: string
  title: string
  setTitle: (value: string) => void
  body: string
  setBody: (value: string) => void
  draft: boolean
  setDraft: (value: boolean) => void
  stackedCreationSupported: boolean
  stackParentReview: HostedReviewStackParent | null
  aiGenerationEnabled: boolean
  generating: boolean
  generateDisabled: boolean
  generateDisabledReason?: string
  generateError: string | null
  createError: string | null
  isCreating: boolean
  pushBeforeCreate: boolean
  /** Another Git operation on this branch blocks creating for now. */
  createBlocked: boolean
  refreshing?: boolean
  onRefresh?: () => void
  onGenerate: () => void
  onCancelGenerate: () => void
  onCreate: (stacked: boolean) => void
}

export function PullRequestCreateForm({
  imageUpload,
  imageUploadPending = false,
  provider,
  branch,
  title,
  setTitle,
  body,
  setBody,
  draft,
  setDraft,
  stackedCreationSupported,
  stackParentReview,
  aiGenerationEnabled,
  generating,
  generateDisabled,
  generateDisabledReason,
  generateError,
  createError,
  isCreating,
  pushBeforeCreate,
  createBlocked,
  refreshing = false,
  onRefresh,
  onGenerate,
  onCancelGenerate,
  onCreate,
  ...basePicker
}: PullRequestCreateFormProps): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const descriptionId = useId()
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const copy = localizedHostedReviewCopy(resolveSupportedHostedReviewCopyProvider(provider), t)
  // A provider without drafts must not carry a stale draft choice into the button.
  const supportsDraft = hostedReviewProviderSupportsDraft(provider)
  const head = normalizeHostedReviewHeadRef(branch)
  const baseLabel = hostedReviewBaseLabel(basePicker.base).trim()
  const baseSameAsBranch = hostedReviewBaseMatchesHead(basePicker.base, branch)

  const stackParent =
    provider === 'github' && stackedCreationSupported && !baseSameAsBranch
      ? stackParentReview
      : null
  // Keyed to its parent, so another base never inherits the choice.
  const stackKey = stackParent ? `${baseLabel}:${stackParent.number}` : null
  const [stackedKey, setStackedKey] = useState<string | null>(null)
  const stacked = stackKey !== null && stackedKey === stackKey

  // Generate-before-create holds isCreating through generation; Creating shows once the request runs.
  const creating = isCreating && !generating
  const locked = generating || isCreating
  let disabledReason: string | undefined
  if (generating) {
    disabledReason = t(
      'auto.components.right.sidebar.SourceControl.318e2a7f88',
      'Wait for AI generation to finish.'
    )
  } else if (!title.trim()) {
    disabledReason = t(
      'auto.components.right.sidebar.SourceControl.f3a8b2c1d0e5',
      'Enter a {{value0}} title.',
      { value0: copy.reviewLabel }
    )
  } else if (!baseLabel) {
    disabledReason = t(
      'auto.components.right.sidebar.SourceControl.f76307c1f7',
      'Choose a base branch.'
    )
  } else if (baseSameAsBranch) {
    disabledReason = t(
      'auto.components.right.sidebar.SourceControl.4f76c0a9de',
      'Base branch must differ from the head branch.'
    )
  }

  return (
    <div className="@container px-3 py-4 text-[13px] leading-5 text-foreground">
      <div className="flex h-7 items-center">
        <h2 className="min-w-0 truncate text-sm font-semibold">
          {t('auto.components.right.sidebar.SourceControl.e1970d327d', 'New {{value0}}', {
            value0: copy.reviewLabel
          })}
        </h2>
        {onRefresh ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-toolbar"
            disabled={refreshing || locked}
            aria-busy={refreshing || undefined}
            aria-label={t('auto.components.right.sidebar.ChecksPanel.7f4489f370', 'Refresh')}
            onClick={onRefresh}
          >
            <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} />
          </Button>
        ) : null}
        {aiGenerationEnabled ? (
          <div className="ml-auto flex shrink-0">
            <GenerateButton
              generating={generating}
              disabled={!generating && (generateDisabled || isCreating)}
              disabledReason={generateDisabledReason}
              onGenerate={onGenerate}
              onCancel={onCancelGenerate}
            />
          </div>
        ) : null}
      </div>

      <BranchRow
        {...basePicker}
        head={head}
        disabled={locked}
        sameBase={baseSameAsBranch}
        reviewLabel={copy.reviewLabel}
      />

      <Label htmlFor={titleId} variant="sidebar-field" className="mt-4 mb-2">
        {t('auto.components.right.sidebar.SourceControl.7d6a8f0082', 'Title')}
      </Label>
      <div className="relative">
        <Textarea
          id={titleId}
          variant="line"
          rows={1}
          aria-busy={generating || undefined}
          value={title}
          disabled={locked}
          onChange={(event) => setTitle(event.target.value.replace(/\s*\n\s*/g, ' '))}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isImeCompositionKeyDown(event)) {
              event.preventDefault()
              descriptionRef.current?.focus()
            }
          }}
        />
        {generating ? <CreateHostedReviewFieldSkeleton variant="title" /> : null}
      </div>

      <Label htmlFor={descriptionId} variant="sidebar-field" className="mt-4 mb-2">
        {t('auto.components.GitHubItemDialog.52b20b56f7', 'Description')}
      </Label>
      <div className="relative">
        <GitHubImageTextarea
          ref={descriptionRef}
          id={descriptionId}
          imageUpload={imageUpload}
          aria-busy={generating || undefined}
          value={body}
          disabled={locked}
          onValueChange={setBody}
          className={cn(
            COMPOSER_TEXTAREA_CLASS,
            'block max-h-80 min-h-39 resize-y px-3 py-2 text-sm leading-5.5 scrollbar-sleek [field-sizing:content] wrap-anywhere',
            generating && 'text-transparent disabled:opacity-100'
          )}
        />
        {generating ? <CreateHostedReviewFieldSkeleton variant="description" /> : null}
        <span role="status" className="sr-only">
          {generating
            ? t(
                'auto.components.right.sidebar.SourceControl.9484270f45',
                'Generating title & description…'
              )
            : null}
        </span>
      </div>

      {stackParent ? (
        <StackOption
          parentNumber={stackParent.number}
          stacked={stacked}
          disabled={locked}
          onChange={(value) => setStackedKey(value ? stackKey : null)}
        />
      ) : null}

      {generateError ? <CreateError>{generateError}</CreateError> : null}
      {createError ? <CreateError>{createError}</CreateError> : null}

      <div className="mt-4 flex justify-end">
        <PullRequestCreateButton
          copy={copy}
          push={pushBeforeCreate}
          draft={supportsDraft && draft}
          setDraft={setDraft}
          supportsDraft={supportsDraft}
          creating={creating}
          modeLocked={locked}
          disabled={locked || createBlocked || imageUploadPending || disabledReason !== undefined}
          disabledReason={disabledReason}
          onCreate={() => onCreate(stacked)}
        />
      </div>
    </div>
  )
}
