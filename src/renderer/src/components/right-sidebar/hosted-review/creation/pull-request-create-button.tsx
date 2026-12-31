import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { LocalizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'

function createLabel(
  { draft, push, shortLabel }: { draft: boolean; push: boolean; shortLabel: string },
  t: Translate
): string {
  const values = { value0: shortLabel }
  if (push) {
    return draft
      ? t(
          'auto.components.right.sidebar.PullRequestCreateForm.pushAndCreateDraft',
          'Push & Create Draft {{value0}}',
          values
        )
      : t(
          'auto.components.right.sidebar.CreateHostedReviewComposer.741ff8a0d2',
          'Push & Create {{value0}}',
          values
        )
  }
  return draft
    ? t(
        'auto.components.right.sidebar.PullRequestCreateForm.createDraft',
        'Create Draft {{value0}}',
        values
      )
    : t('auto.components.right.sidebar.SourceControl.5acbcedc1a', 'Create {{value0}}', values)
}

/** Creates the review. Its menu only chooses what the button does; it never submits. */
export function PullRequestCreateButton({
  copy,
  push,
  draft,
  setDraft,
  supportsDraft,
  creating,
  modeLocked,
  disabled,
  disabledReason,
  onCreate
}: {
  copy: LocalizedHostedReviewCopy
  push: boolean
  draft: boolean
  setDraft: (value: boolean) => void
  supportsDraft: boolean
  creating: boolean
  modeLocked: boolean
  disabled: boolean
  disabledReason?: string
  onCreate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const shortLabel = copy.shortLabel
  return (
    // A disabled button takes no pointer events, so the reason sits on its wrapper.
    <ButtonGroup className="min-w-0" title={disabledReason}>
      <Button
        type="button"
        size="sidebar-action"
        disabled={disabled}
        onClick={onCreate}
        className="min-w-0 shrink"
      >
        {/* The label keeps its width under "Creating...", so the button never resizes. */}
        <span className="grid min-w-0">
          <span
            className={cn('col-start-1 row-start-1 truncate', creating && 'invisible')}
            aria-hidden={creating || undefined}
          >
            {createLabel({ draft, push, shortLabel }, t)}
          </span>
          {creating ? (
            <span className="col-start-1 row-start-1 truncate">
              {t('auto.components.right.sidebar.SourceControl.26511c22b4', 'Creating...')}
            </span>
          ) : null}
        </span>
      </Button>
      {supportsDraft ? (
        <>
          <span
            className={cn('w-px shrink-0 bg-primary', disabled && 'opacity-50')}
            aria-hidden="true"
          >
            <span className="block h-full bg-primary-foreground/20" />
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                disabled={modeLocked}
                aria-label={t(
                  'auto.components.right.sidebar.HostedReviewActions.2bfaf4379c',
                  'More {{value0}} actions',
                  { value0: copy.reviewLabel }
                )}
              >
                <ChevronDown className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" density="comfortable" className="min-w-0">
              {[false, true].map((draftMode) => (
                <DropdownMenuItem
                  key={String(draftMode)}
                  role="menuitemradio"
                  aria-checked={draft === draftMode}
                  onSelect={() => setDraft(draftMode)}
                >
                  {createLabel({ draft: draftMode, push, shortLabel }, t)}
                  <Check
                    className={cn('ml-auto size-3.5', draft !== draftMode && 'invisible')}
                    aria-hidden="true"
                  />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : null}
    </ButtonGroup>
  )
}
