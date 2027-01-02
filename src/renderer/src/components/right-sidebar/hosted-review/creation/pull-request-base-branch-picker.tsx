import { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { hostedReviewBaseLabel } from '#shared/source-control/hosted-review/hosted-review-refs'
import { PullRequestBranchName } from './pull-request-branch-name'

export type PullRequestBaseBranchPickerProps = {
  base: string
  setBase: (value: string) => void
  repoDefaultBase: string | null
  baseQuery: string
  setBaseQuery: (value: string) => void
  baseResults: string[]
  setBaseResults: (value: string[]) => void
  baseSearchPending: boolean
  baseSearchError: string | null
}

function listBranches(refs: (string | null)[]): Map<string, string> {
  const refsByLabel = new Map<string, string>()
  for (const ref of refs) {
    const label = hostedReviewBaseLabel(ref ?? '').trim()
    if (ref && label && !refsByLabel.has(label)) {
      refsByLabel.set(label, ref)
    }
  }
  return refsByLabel
}

export function PullRequestBaseBranchPicker({
  base,
  setBase,
  repoDefaultBase,
  baseQuery,
  setBaseQuery,
  baseResults,
  setBaseResults,
  baseSearchPending,
  baseSearchError,
  boundary,
  disabled,
  invalid
}: PullRequestBaseBranchPickerProps & {
  boundary: Element | null
  disabled: boolean
  invalid: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const baseLabel = hostedReviewBaseLabel(base)
  const query = baseQuery.trim()
  const searchWords = toSearchWords(query)
  const knownBranches = [...listBranches([repoDefaultBase, base])]
    .filter(([label]) => {
      const foldedLabel = foldSearchText(label)
      return searchWords.every((word) => includesComposedSearchText(foldedLabel, word))
    })
    .map(([, ref]) => ref)
  const branches = [...listBranches([...knownBranches, ...baseResults])]
  const canUseQuery = !baseSearchPending && !branches.some(([label]) => label === query)
  const options = listBranches([...branches.map(([, ref]) => ref), canUseQuery ? query : null])
  let status = baseSearchError
  if (!status && query && branches.length === 0) {
    status = baseSearchPending
      ? t('auto.components.settings.BaseRefPicker.a4a9372eb2', 'Searching branches...')
      : t(
          'auto.components.right.sidebar.CreateHostedReviewBasePicker.5a9315b61a',
          'No branches match “{{value0}}”. Press Enter to use it anyway.',
          { value0: query }
        )
  }

  const changeOpen = (next: boolean): void => {
    setOpen(next)
    setBaseQuery('')
    setBaseResults([])
  }
  const choose = (value: string): void => {
    setBase(value)
    changeOpen(false)
  }
  const handleEnter = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || isImeCompositionKeyDown(event)) {
      return
    }
    // Rows still belong to the previous query while a search is pending, so Enter waits.
    if (query && (baseSearchPending || branches.length === 0)) {
      event.preventDefault()
      if (!baseSearchPending) {
        choose(query)
      }
    }
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline-disclosure-field"
          size="sidebar-field"
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-label={t(
            'auto.components.right.sidebar.PullRequestCreateForm.baseBranch',
            'Base branch, {{value0}}',
            { value0: baseLabel }
          )}
          title={baseLabel}
          className="min-w-18 shrink justify-between"
        >
          <PullRequestBranchName name={baseLabel} />
          <ChevronDown className="-ml-0.5 size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionBoundary={boundary}
        collisionPadding={{ left: 12, right: 12 }}
        className="w-80 max-w-(--radix-popover-content-available-width)"
      >
        <Command
          shouldFilter={false}
          density="model"
          defaultValue={listBranches([repoDefaultBase, base]).get(baseLabel)}
        >
          <CommandInput
            variant="menu"
            placeholder={t('sourceControl.branchPicker.search', 'Search branches')}
            value={baseQuery}
            onValueChange={setBaseQuery}
            onKeyDown={handleEnter}
          />
          {status ? (
            <p role="status" className="p-2 text-[13px] text-muted-foreground wrap-anywhere">
              {status}
            </p>
          ) : null}
          <CommandList className="max-h-40">
            <CommandGroup>
              {[...options].map(([label, ref]) => (
                <CommandItem
                  key={ref}
                  value={ref}
                  title={label}
                  selection="palette"
                  data-current={label === baseLabel ? 'true' : undefined}
                  onSelect={() => choose(ref)}
                >
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {label === baseLabel ? (
                    <Check className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
