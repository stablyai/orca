import { memo, useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronDown, ClipboardCheck, Copy, GitBranch, Info } from 'lucide-react'
import { toast } from 'sonner'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import type { BranchPickerRow } from './branch-picker-rows'
import { useBranchPicker, type BranchPickerOptions } from './use-branch-picker'

type BranchPickerProps = BranchPickerOptions & {
  /** Replaces the header trigger; it must forward a ref and props to a button. */
  trigger?: ReactNode
  /** Adds a copy button to the current branch's row. */
  showCopyBranch?: boolean
}
export function BranchPicker({
  branch,
  blocker,
  trigger,
  showCopyBranch,
  ...options
}: BranchPickerProps) {
  const t = useTranslate()
  useUiLanguageRevision()
  const picker = useBranchPicker({ ...options, branch, blocker })
  const searched = picker.query.trim()
  // Keep copying the displayed branch available while localBranches is loading or unreachable.
  const fallbackCurrentRow = useMemo<BranchPickerRow | null>(() => {
    if (
      !picker.open ||
      !showCopyBranch ||
      !branch ||
      picker.rows.some(
        (row) => row.current || (row.target.kind === 'local' && row.target.name === branch)
      )
    ) {
      return null
    }
    return { target: { kind: 'local', name: branch }, label: branch, current: true }
  }, [picker.open, showCopyBranch, branch, picker.rows])
  // Use the same keyed list so a pending copy survives discovery of the current branch.
  const rows = fallbackCurrentRow ? [fallbackCurrentRow, ...picker.rows] : picker.rows
  // A full remote name can resolve to the current branch. Until discovery settles,
  // keep Enter off prefix matches unless the user navigates to one.
  const possibleRemote =
    picker.branchQuery.endsWith(`/${branch}`) && rows.some((row) => row.searching)
  const currentRemote = rows.find((row) => row.current && (row.exact || possibleRemote))
  const [selection, setSelection] = useState<{ row: BranchPickerRow; value: string }>()
  return (
    <Popover open={picker.open} onOpenChange={picker.setOpen}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            aria-label={t('sourceControl.branchPicker.switch', 'Switch branch: {{branch}}', {
              branch
            })}
            className="flex min-w-0 items-center gap-1 rounded-sm font-mono text-[10.5px] font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <GitBranch className="size-3 shrink-0" />
            <span className="truncate" title={branch}>
              {branch}
            </span>
            <ChevronDown className="size-3 shrink-0" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <Command
          shouldFilter={false}
          value={
            currentRemote
              ? selection?.row.target === currentRemote.target
                ? selection.value
                : `local:${currentRemote.label}`
              : undefined
          }
          onValueChange={(value) => currentRemote && setSelection({ row: currentRemote, value })}
        >
          <CommandInput
            placeholder={t('sourceControl.branchPicker.search', 'Search branches')}
            value={picker.query}
            onValueChange={(query) => {
              setSelection(undefined)
              picker.setQuery(query)
            }}
          />
          {[blocker, picker.error ?? picker.discoveryError].map(
            (reason) =>
              reason && (
                <p
                  key={reason}
                  role="status"
                  className="flex items-start gap-2 border-b bg-muted/50 px-3 py-2 text-xs text-muted-foreground"
                >
                  <Info className="mt-px size-3.5 shrink-0" />
                  {reason}
                </p>
              )
          )}
          <CommandList>
            {rows.map((row) => (
              <BranchRow
                key={`${row.target.kind}:${row.target.name}`}
                row={row}
                branch={branch}
                openedAt={picker.openedAt}
                disabled={picker.pending || picker.isBlocked(row)}
                onSelect={picker.select}
                // Otherwise disabled, so a search for another branch highlights its first match.
                exactCurrentMatch={
                  row.current === true &&
                  picker.branchQuery !== '' &&
                  (picker.branchQuery === row.label || row === currentRemote)
                }
                showCopy={row.current && showCopyBranch && (!searched || searched === row.label)}
              />
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

const BranchRow = memo(function BranchRow({
  row,
  branch,
  openedAt,
  disabled,
  onSelect,
  exactCurrentMatch,
  showCopy
}: {
  row: BranchPickerRow
  branch: string
  openedAt: number
  disabled: boolean
  onSelect: (row: BranchPickerRow) => Promise<void>
  exactCurrentMatch: boolean
  showCopy?: boolean
}) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  useUiLanguageRevision()
  return (
    <CommandItem
      value={`${row.target.kind}:${row.target.name}`}
      data-current={row.current ? 'true' : undefined}
      selection="palette"
      // A disabled item swallows pointer events, so a row carrying the copy button stays enabled; select ignores it.
      disabled={row.current ? !showCopy && !exactCurrentMatch : disabled}
      onSelect={() => void onSelect(row)}
    >
      <span
        className={cn('min-w-0 flex-1 truncate', row.searching && 'text-muted-foreground')}
        title={row.target.kind === 'new' ? undefined : row.label}
      >
        {row.target.kind === 'new' && !row.searching
          ? t('sourceControl.branchPicker.create', 'Create branch {{name}} from {{branch}}', {
              name: row.label,
              branch
            })
          : row.label}
      </span>
      {row.current ? (
        <>
          {showCopy && <BranchCopyButton branch={row.target.name} />}
          <Check className="size-3" />
        </>
      ) : row.target.kind === 'remote' ? (
        <span className="text-xs text-muted-foreground">
          {t('sourceControl.branchPicker.remote', 'remote')}
        </span>
      ) : row.committedAt ? (
        <span className="text-xs text-muted-foreground">
          {formatUiRelativeTime(row.committedAt - openedAt, intlLocale, openedAt)}
        </span>
      ) : null}
    </CommandItem>
  )
})

function BranchCopyButton({ branch }: { branch: string }) {
  const t = useTranslate()
  const { copyText, status, feedbackId } = useClipboardTextCopyFeedback(branch, {
    onCopyError: () =>
      toast.error(t('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy"))
  })
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="size-5"
        aria-label={t('sourceControl.branchPicker.copy', 'Copy branch name')}
        onClick={(event) => {
          // The row owns selection; copying must not reach it.
          event.stopPropagation()
          void copyText()
        }}
        onKeyDown={(event) => {
          // cmdk's root turns Enter into a select of the highlighted row.
          if (event.key === 'Enter' || event.key === ' ') {
            event.stopPropagation()
          }
        }}
      >
        {status === 'copied' ? (
          <ClipboardCheck className="size-3 text-status-success" />
        ) : (
          <Copy className="size-3" />
        )}
      </Button>
      <span role="status" className="sr-only">
        {status === 'copied' && (
          <span key={feedbackId}>
            {t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')}
          </span>
        )}
      </span>
    </>
  )
}
