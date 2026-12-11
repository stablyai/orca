import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React, { useId, useState } from 'react'
import { Box, ChevronDown, Cloud } from 'lucide-react'
import { PopoverAnchor } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { HostRowIcon } from '../../host-picker/host-row-icon'
import { COMBOBOX_FIELD_SHELL } from '../type-ahead/type-ahead-combobox-styles'
import { MiddleEllipsisLabel } from './MiddleEllipsisLabel'

/** Overlay the committed selection while keeping the input ready to search. */
export default function RunTargetField({
  fieldName,
  query,
  onQueryChange,
  open,
  onOpenRequest,
  onToggle,
  committed,
  recipeKind,
  hostId,
  icon,
  label,
  detail,
  controlsId,
  activeDescendantId,
  inputRef,
  errorId,
  onKeyDown,
  truncateMiddle = false,
  disabled = false
}: {
  fieldName?: string
  query: string
  onQueryChange: (value: string) => void
  open: boolean
  onOpenRequest: () => void
  onToggle: () => void
  committed: boolean
  /** A committed recipe selection; Orca Cloud keeps its own glyph. */
  recipeKind: 'orca-cloud' | 'recipe' | null
  hostId: ExecutionHostId | null
  /** The picked row's own icon, e.g. a WSL distro's penguin; else the host's. */
  icon?: React.ReactNode
  label: string
  detail: string
  /** The main listbox id, plus an open submenu's listbox id. */
  controlsId: string
  activeDescendantId: string | undefined
  inputRef: React.RefObject<HTMLInputElement | null>
  errorId?: string
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  /** A long label loses its middle rather than its end. */
  truncateMiddle?: boolean
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [tooltipOpen, setTooltipOpen] = useState(false)
  // Opening the list ends a tooltip, so closing it (Escape) doesn't bring the tooltip back unasked.
  if (open && tooltipOpen) {
    setTooltipOpen(false)
  }
  // The visible name is drawn over the search input and hidden from assistive tech, so the committed
  // target is its description: it holds whatever is typed or highlighted, until a row is picked.
  const committedId = useId()
  return (
    <Tooltip open={tooltipOpen && committed && !open} onOpenChange={setTooltipOpen}>
      <PopoverAnchor asChild>
        <TooltipTrigger asChild>
          <div
            data-run-target-combobox-root="true"
            onClick={() => {
              if (disabled) {
                return
              }
              inputRef.current?.focus()
              onOpenRequest()
            }}
            className={cn(
              COMBOBOX_FIELD_SHELL,
              'has-aria-invalid:border-destructive has-aria-invalid:ring-destructive/20 dark:has-aria-invalid:ring-destructive/40',
              disabled && 'pointer-events-none opacity-50'
            )}
          >
            {/* No empty icon slot before the placeholder. */}
            {committed ? (
              <span className="flex w-4 shrink-0 items-center justify-center">
                {recipeKind === 'orca-cloud' ? (
                  <Cloud className="size-3.5 shrink-0 text-muted-foreground" />
                ) : recipeKind === 'recipe' ? (
                  <Box className="size-3.5 shrink-0 text-muted-foreground" />
                ) : icon ? (
                  icon
                ) : hostId ? (
                  <HostRowIcon hostId={hostId} />
                ) : null}
              </span>
            ) : null}
            <div className="relative min-w-0 flex-1 overflow-hidden">
              {label ? (
                <span id={committedId} className="sr-only">
                  {label}
                </span>
              ) : null}
              <ImeInput
                ref={inputRef}
                type="text"
                role="combobox"
                disabled={disabled}
                data-run-target-combobox-root="true"
                aria-label={
                  fieldName ?? t('auto.components.new.workspace.RunTargetCombobox.label', 'Run on')
                }
                aria-expanded={open}
                aria-controls={controlsId}
                aria-autocomplete="list"
                aria-activedescendant={open ? activeDescendantId : undefined}
                aria-invalid={errorId ? true : undefined}
                aria-describedby={
                  [label ? committedId : undefined, errorId].filter(Boolean).join(' ') || undefined
                }
                value={query}
                placeholder={
                  committed
                    ? ''
                    : t(
                        'auto.components.NewWorkspaceComposerCard.chooseWhereToRun',
                        'Choose where to run'
                      )
                }
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={onKeyDown}
                className={cn(
                  'w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground',
                  committed && 'text-transparent caret-foreground'
                )}
              />
              {committed ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex items-center text-sm"
                >
                  {truncateMiddle ? (
                    <MiddleEllipsisLabel text={label} />
                  ) : (
                    <span className="min-w-0 truncate">{label}</span>
                  )}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              aria-label={t(
                'auto.components.new.workspace.RunTargetCombobox.browse',
                'Browse run targets'
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation()
                inputRef.current?.focus()
                onToggle()
              }}
              className="-mr-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
            </button>
          </div>
        </TooltipTrigger>
      </PopoverAnchor>
      {committed ? (
        <TooltipContent side="top" sideOffset={4} className="max-w-96 break-all">
          <div className="font-medium">{label}</div>
          <div>{detail}</div>
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}
