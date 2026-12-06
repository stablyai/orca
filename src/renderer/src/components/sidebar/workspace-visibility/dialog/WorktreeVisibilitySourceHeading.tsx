import React, { useRef } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { getRuntimePathBasename } from '../../../../../../shared/file-access/cross-platform-path'
import { useTranslate } from '@/i18n/use-translate'
import {
  getWorktreeVisibilitySourceLabel,
  getWorktreeVisibilitySourcePath
} from '../sources/worktree-visibility-source-rows'
import {
  getWorktreeVisibilityOverrideNotice,
  worktreeVisibilityValueLabel
} from '../sources/worktree-visibility-source-provenance'
import type { WorktreeVisibilityListSource } from './worktree-visibility-list-model'

type Props = {
  source: WorktreeVisibilityListSource
  rowProps: React.HTMLAttributes<HTMLDivElement> & { 'data-row-key': string; tabIndex: number }
  menuOpen: boolean
  disabled: boolean
  onMenuOpenChange: (open: boolean) => void
  onToggle: (enabled: boolean) => void
  onUseGlobal: () => void
  onRemove: () => void
  onOpenGlobalSettings: () => void
}

export function WorktreeVisibilitySourceHeading({
  source,
  rowProps,
  menuOpen,
  disabled,
  onMenuOpenChange,
  onToggle,
  onUseGlobal,
  onRemove,
  onOpenGlobalSettings
}: Props): React.JSX.Element {
  const t = useTranslate()
  const rowRef = useRef<HTMLDivElement>(null)
  const { row, provenance, visibility, foundCount } = source
  const label = getWorktreeVisibilitySourceLabel(row, t)
  // Trimmed first: a stored root may keep its trailing separator, which the basename drops.
  const rootPath = row.kind === 'custom' ? row.source.rootPath.replace(/[\\/]+$/, '') : ''
  const folderName = getRuntimePathBasename(rootPath)
  const overrideNotice = getWorktreeVisibilityOverrideNotice(provenance, visibility, t)
  const showAllLabel = t(
    'auto.components.sidebar.WorktreeVisibilityDialog.showAllFrom',
    'Show all from {{value0}}',
    { value0: row.kind === 'custom' ? row.source.rootPath : label }
  )
  const foundLabel = t(
    'auto.components.sidebar.WorktreeVisibilitySourceList.found',
    '{{value0}} found',
    {
      value0: foundCount
    }
  )
  const optionsLabel = t(
    'auto.components.sidebar.WorktreeVisibilityDialog.sourceOptions',
    '{{value0}} options',
    { value0: label }
  )
  return (
    <div
      {...rowProps}
      ref={rowRef}
      role="row"
      aria-label={`${label}, ${foundLabel}`}
      data-source-row={source.key}
      // Why padding, not margin: windowed rows are measured by their box, and a margin would overlap the next row.
      className="group sticky top-0 z-10 -mx-2 bg-popover pt-1.5 outline-none"
    >
      <span
        role="gridcell"
        className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 group-hover:bg-accent group-focus-visible:ring-2 group-focus-visible:ring-ring/50 group-focus-visible:ring-inset"
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {row.kind === 'custom' ? (
            // Why CSS, not a measured ellipsis: a content-sized label would size itself to its own truncation.
            <span className="flex min-w-0 text-[13px] font-medium whitespace-pre">
              <span className="min-w-0 shrink-[1000] truncate">
                {rootPath.slice(0, rootPath.length - folderName.length)}
              </span>
              <span className="min-w-0 truncate">{folderName}</span>
            </span>
          ) : (
            <span className="truncate text-[13px] font-medium">{label}</span>
          )}
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground" aria-hidden>
            {foundCount}
          </span>
        </span>
        <DropdownMenu open={menuOpen} onOpenChange={onMenuOpenChange}>
          {/* Why a wrapper: Button owns its effects, so the hover reveal lives on this span. */}
          <span
            className={
              overrideNotice
                ? 'inline-flex'
                : 'inline-flex opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 has-[[data-state=open]]:opacity-100'
            }
          >
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                tabIndex={-1}
                aria-label={overrideNotice ? `${optionsLabel}. ${overrideNotice}` : optionsLabel}
              >
                {overrideNotice ? (
                  <span className="size-1.5 rounded-full bg-foreground" aria-hidden />
                ) : (
                  <MoreHorizontal />
                )}
              </Button>
            </DropdownMenuTrigger>
          </span>
          <DropdownMenuContent
            align="end"
            className="max-w-80"
            onCloseAutoFocus={(event) => {
              // Why the row: the trigger is outside the list's Tab order, so arrows would stop working there.
              event.preventDefault()
              rowRef.current?.focus()
            }}
          >
            <DropdownMenuLabel>
              <span className="font-mono font-normal break-all">
                {row.kind === 'custom'
                  ? row.source.rootPath
                  : getWorktreeVisibilitySourcePath(row, t)}
              </span>
            </DropdownMenuLabel>
            {provenance && provenance.kind !== 'project-source' ? (
              <DropdownMenuItem
                disabled={disabled || provenance.kind !== 'project-override'}
                onSelect={onUseGlobal}
              >
                {t('auto.components.sidebar.WorktreeVisibilitySourceList.useGlobal', 'Use global')}
                <span className="ml-auto pl-4 text-xs text-muted-foreground">
                  {worktreeVisibilityValueLabel(provenance.globalVisibility, t)}
                </span>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={onOpenGlobalSettings}>
              {t(
                'auto.components.sidebar.WorktreeVisibilityDialog.openGlobalSettings',
                'Global settings'
              )}
            </DropdownMenuItem>
            {source.removable ? (
              <DropdownMenuItem variant="destructive" disabled={disabled} onSelect={onRemove}>
                {t(
                  'auto.components.sidebar.WorktreeVisibilitySourceList.removeLocation',
                  'Remove custom location'
                )}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Why a wrapper: the trigger's own data-state would replace the switch's checked state. */}
            <span className="inline-flex">
              <Switch
                tabIndex={-1}
                checked={visibility === 'show'}
                disabled={disabled}
                aria-label={showAllLabel}
                onCheckedChange={onToggle}
              />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {showAllLabel}
          </TooltipContent>
        </Tooltip>
      </span>
    </div>
  )
}
