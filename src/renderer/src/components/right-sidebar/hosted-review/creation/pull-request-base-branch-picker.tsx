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
import { hostedReviewBaseLabel } from '#shared/source-control/hosted-review/hosted-review-refs'
import { PullRequestBranchName } from './pull-request-branch-name'

// Below this the base-ref lookup does not run, so only the known branches are listed.
const MIN_SEARCH_LENGTH = 2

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
  disabled,
  invalid
}: PullRequestBaseBranchPickerProps & {
  disabled: boolean
  invalid: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const baseLabel = hostedReviewBaseLabel(base)
  const query = baseQuery.trim()
  const knownBranches = [...listBranches([repoDefaultBase, base])]
    .filter(([label]) => label.toLowerCase().includes(query.toLowerCase()))
    .map(([, ref]) => ref)
  const branches = [...listBranches([...knownBranches, ...baseResults])]
  const showNoResults =
    branches.length === 0 &&
    query.length >= MIN_SEARCH_LENGTH &&
    !baseSearchPending &&
    !baseSearchError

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
    // Rows still belong to the previous query while a search is pending.
    if (query && baseSearchPending) {
      event.preventDefault()
      return
    }
    if (query && branches.length === 0) {
      event.preventDefault()
      choose(query)
    }
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline-disclosure"
          size="toolbar"
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-label={t(
            'auto.components.right.sidebar.PullRequestCreateForm.baseBranch',
            'Base branch, {{value0}}',
            { value0: baseLabel }
          )}
          title={baseLabel}
          className="min-w-18 shrink justify-between px-2 text-[13px] font-normal has-[>svg]:px-2"
        >
          <PullRequestBranchName name={baseLabel} />
          <ChevronDown className="size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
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
          {showNoResults || baseSearchError ? (
            <p role="status" className="p-2 text-[13px] text-muted-foreground wrap-anywhere">
              {baseSearchError ??
                t(
                  'auto.components.right.sidebar.CreateHostedReviewBasePicker.5a9315b61a',
                  'No branches match “{{value0}}”. Press Enter to use it anyway.',
                  { value0: query }
                )}
            </p>
          ) : null}
          <CommandList className="max-h-40">
            <CommandGroup>
              {branches.map(([label, ref]) => (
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
