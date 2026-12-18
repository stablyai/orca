import { useEffect, useState } from 'react'
import { Check, ChevronDown, GitBranch, LoaderCircle } from 'lucide-react'
import { branchRefLabel, branchRefLabels } from '../../../../../shared/git/refs/branch-ref-label'
import { isSafeGitRefName } from '../../../../../shared/git/status/git-status-upstream-ref'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isRuntimeRepoRefSearchQueryWithinLimit } from '@/runtime/source-control/references/runtime-repo-search-bounds'

type Props = {
  repoId: string
  memberId: string
  label: string
  placeholder: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
}

export function MemberBaseBranchPicker({
  repoId,
  memberId,
  label,
  placeholder,
  value,
  disabled,
  onChange
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<string[] | 'error' | null>(null)
  const typed = query.trim()
  const withinLimit = isRuntimeRepoRefSearchQueryWithinLimit(typed)

  useEffect(() => {
    if (!open || !withinLimit) {
      return
    }
    let cancelled = false
    const timer = window.setTimeout(
      () => {
        void window.api.repos
          .searchBaseRefs({
            repoId,
            memberId,
            hostId: LOCAL_EXECUTION_HOST_ID,
            query: typed,
            limit: 100
          })
          .then((refs) => {
            if (!cancelled) {
              setResults(refs)
            }
          })
          .catch(() => {
            if (!cancelled) {
              setResults('error')
            }
          })
      },
      typed ? 150 : 0
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, repoId, memberId, typed, withinLimit])

  const refs = Array.isArray(results) ? results : []
  const labels = branchRefLabels(refs)
  const display = value ? branchRefLabel(value) : placeholder
  const custom =
    typed &&
    withinLimit &&
    !typed.startsWith('-') &&
    isSafeGitRefName(`refs/heads/${typed}`) &&
    !refs.some((ref) => ref === typed || labels.get(ref) === typed)

  function changeOpen(next: boolean): void {
    setOpen(next)
    setResults(null)
    setQuery('')
  }

  function pick(next: string): void {
    onChange(next)
    changeOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="outline"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          disabled={disabled}
          title={value || placeholder}
          className="w-2/5 max-w-48 shrink-0 justify-between"
        >
          <span className={cn('truncate font-mono font-normal', !value && 'text-muted-foreground')}>
            {display}
          </span>
          <ChevronDown className="size-3 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 max-w-[var(--radix-popover-content-available-width)]"
      >
        <Command shouldFilter={false} label={label}>
          <CommandInput
            value={query}
            onValueChange={(next) => {
              if (next.trim() !== typed) {
                setResults(null)
              }
              setQuery(next)
            }}
            placeholder={t('newWorkspace.memberBaseBranches.search', 'Search or enter a branch')}
          />
          <CommandList className="max-h-64">
            {!typed && (
              <CommandItem value="default" onSelect={() => pick('')}>
                <Check className={cn('size-3.5', value && 'opacity-0')} />
                {t('auto.components.automations.CreateFromPicker.ef6d762538', 'Project default')}
              </CommandItem>
            )}
            {withinLimit && !results ? (
              <div
                className="flex items-center gap-2 p-3 text-xs text-muted-foreground"
                role="status"
              >
                <LoaderCircle className="size-3.5 motion-safe:animate-spin" />
                {t(
                  'auto.components.automations.CreateFromPicker.9ce96621f4',
                  'Searching branches...'
                )}
              </div>
            ) : (
              <>
                {refs.map((ref) => (
                  <CommandItem key={ref} value={ref} onSelect={() => pick(ref)}>
                    {value === ref ? (
                      <Check className="size-3.5" />
                    ) : (
                      <GitBranch className="size-3.5 text-muted-foreground" />
                    )}
                    <span className="truncate font-mono text-xs" title={ref}>
                      {labels.get(ref)}
                    </span>
                  </CommandItem>
                ))}
                {!refs.length && (
                  <div role="status" className="p-3 text-xs text-muted-foreground">
                    {results === 'error'
                      ? t(
                          'components.toastFallbacks.baseBranchLookupFailedTitle',
                          'Could not look up the base branch'
                        )
                      : t(
                          'auto.components.automations.CreateFromPicker.79512f22a7',
                          'No branches found.'
                        )}
                  </div>
                )}
                {custom && (
                  <CommandItem value="custom" onSelect={() => pick(typed)}>
                    <span className="truncate" title={typed}>
                      {t('newWorkspace.memberBaseBranches.useRef', 'Use “{{ref}}” as entered', {
                        ref: typed
                      })}
                    </span>
                  </CommandItem>
                )}
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
