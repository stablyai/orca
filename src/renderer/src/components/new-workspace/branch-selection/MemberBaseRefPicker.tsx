import { useEffect, useState } from 'react'
import { Check, ChevronsUpDown, GitBranch } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { branchRefLabel, branchRefLabels } from '../../../../../shared/git/refs/branch-ref-label'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { isRuntimeRepoRefSearchQueryWithinLimit } from '@/runtime/source-control/references/runtime-repo-search-bounds'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { cn } from '@/lib/class-names'

type Results = { refs: string[]; valid: boolean; defaultRef: string | null }

export function MemberBaseRefPicker({
  repoId,
  memberId,
  hostId,
  disabled,
  value,
  onChange,
  defaultLabel,
  label
}: {
  repoId: string
  memberId: string
  hostId: ExecutionHostId
  disabled: boolean
  value: string
  onChange: (ref: string) => void
  defaultLabel: string
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ query: string; data: Results | null }>()
  const [probedDefault, setProbedDefault] = useState<string | null>(null)
  const search = query.trim()
  const withinLimit = isRuntimeRepoRefSearchQueryWithinLimit(search)
  useEffect(() => {
    if (!open || !withinLimit) {
      return
    }
    const target = ipcOrRuntimeTargetForHostId(hostId)
    let stale = false
    const timer = window.setTimeout(
      () => {
        if (!target) {
          setResult({ query: search, data: null })
          return
        }
        void callRuntimeRpc<Results>(
          target,
          'project.memberBaseRefs',
          { repoId, memberId, query: search },
          { timeoutMs: 15000 }
        ).then(
          (data) => {
            if (stale) {
              return
            }
            setResult({ query: search, data })
            if (!search) {
              setProbedDefault(data.defaultRef)
            }
          },
          () => {
            if (!stale) {
              setResult({ query: search, data: null })
            }
          }
        )
      },
      search ? 180 : 0
    )
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [open, withinLimit, hostId, repoId, memberId, search])

  const data = result?.query === search ? result.data : undefined
  const refs = data?.refs ?? []
  const labels = branchRefLabels(refs)
  const custom =
    search && data?.valid && !refs.some((ref) => ref === search || branchRefLabel(ref) === search)
  const effectiveDefault = probedDefault ?? defaultLabel
  const selectedLabel = value ? branchRefLabel(value) : effectiveDefault
  function changeOpen(next: boolean): void {
    setOpen(next)
    setQuery('')
    setResult(undefined)
  }
  function select(ref: string): void {
    onChange(ref)
    changeOpen(false)
  }
  const error = !withinLimit
    ? t('newWorkspace.memberBaseBranches.tooLong', 'Enter a shorter reference.')
    : data === null
      ? t('newWorkspace.memberBaseBranches.failed', 'Could not check this repository. Try again.')
      : data && !refs.length && search && !custom
        ? t(
            'newWorkspace.memberBaseBranches.notFound',
            'No matching branch, tag or commit in this repository.'
          )
        : null
  return (
    <Popover open={open} onOpenChange={changeOpen} modal>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="toolbar"
          disabled={disabled}
          aria-label={label}
          title={value || effectiveDefault}
          className="w-1/2 max-w-56 justify-start"
        >
          <GitBranch className="size-3.5 shrink-0" />
          <span className={cn('flex-1 truncate text-left', !value && 'text-muted-foreground')}>
            {selectedLabel}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        tone="panel"
        className="w-72"
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.stopPropagation()
          }
        }}
      >
        <Command shouldFilter={false} label={label}>
          <CommandInput
            value={query}
            onValueChange={(next) => {
              setQuery(next)
              if (next.trim() !== search) {
                setResult(undefined)
              }
            }}
            placeholder={t(
              'newWorkspace.memberBaseBranches.search',
              'Search branches, tags or commits'
            )}
            aria-invalid={Boolean(error)}
          />
          <CommandList className="max-h-56">
            {!search && (
              <CommandItem value="default:" onSelect={() => select('')}>
                <Check className={cn('size-4', value && 'opacity-0')} />
                <span>{t('newWorkspace.memberBaseBranches.reset', 'Use project default')}</span>
                <span className="ml-auto truncate text-xs text-muted-foreground">
                  {effectiveDefault}
                </span>
              </CommandItem>
            )}
            {custom && (
              <CommandItem value="custom:" onSelect={() => select(search)}>
                <GitBranch className="size-4" />
                <span className="truncate">
                  {t('newWorkspace.memberBaseBranches.useRef', 'Use {{ref}}', { ref: search })}
                </span>
              </CommandItem>
            )}
            {refs.map((ref) => (
              <CommandItem value={ref} key={ref} onSelect={() => select(ref)}>
                <Check className={cn('size-4', value !== ref && 'opacity-0')} />
                <span className="truncate" title={ref}>
                  {labels.get(ref)}
                </span>
              </CommandItem>
            ))}
            {error ? (
              <p role="alert" className="px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            ) : !data ? (
              <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
                {t(
                  'auto.components.automations.CreateFromPicker.9ce96621f4',
                  'Searching branches...'
                )}
              </p>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
