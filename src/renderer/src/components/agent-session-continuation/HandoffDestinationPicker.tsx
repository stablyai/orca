import { useId, useState } from 'react'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { projectCommandFilter } from '@/lib/workspace/catalog/repo-search'
import { DialogError } from '@/components/ui/dialog-parts'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  PICKER_ROW_SUBTITLE_CLASS,
  PICKER_ROW_TITLE_CLASS
} from '@/components/new-workspace/type-ahead/type-ahead-combobox-styles'

export type HandoffDestination = {
  worktreeId: string
  path: string
  label: string
}

export type HandoffDestinations = {
  originalPath: string
  choices: readonly HandoffDestination[]
  value: HandoffDestination | null
  unavailable: boolean
  beforeOpen?: (hostId: ExecutionHostId | undefined) => boolean
  onChange: (destination: HandoffDestination | null) => void
}

export function HandoffDestinationPicker({
  originalPath,
  choices,
  value,
  unavailable,
  disabled,
  onChange
}: HandoffDestinations & { disabled: boolean }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [open, setOpen] = useState(false)
  const original = {
    worktreeId: 'original',
    path: originalPath,
    label: t('components.agentSessionContinuation.originalDirectory', 'Original directory')
  }
  const selected = value ?? original

  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {t('components.agentSessionContinuation.destination', 'Destination')}
      </label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            size="sm"
            role="combobox"
            aria-expanded={open}
            aria-invalid={unavailable}
            aria-describedby={unavailable ? `${id}-path ${id}-error` : `${id}-path`}
            disabled={disabled}
            className="w-full min-w-0 justify-between"
          >
            <span className="truncate">{selected.label}</span>
            <ChevronDown className="size-4 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)]">
          <Command
            defaultValue={unavailable ? undefined : selected.worktreeId}
            filter={projectCommandFilter}
            className="max-h-[min(var(--radix-popover-content-available-height),24rem)]"
          >
            <CommandInput
              variant="picker"
              placeholder={t(
                'components.agentSessionContinuation.searchWorkspaces',
                'Search workspaces…'
              )}
            />
            <CommandList className="max-h-64 min-h-0 flex-1 scroll-py-1">
              <CommandEmpty>
                {t('components.agentSessionContinuation.noWorkspaces', 'No matching workspaces.')}
              </CommandEmpty>
              <CommandGroup>
                {open &&
                  [original, ...choices].map((choice) => (
                    <CommandItem
                      key={choice.worktreeId}
                      value={choice.worktreeId}
                      keywords={[choice.label, choice.path]}
                      selection="palette"
                      density="picker"
                      onSelect={() => {
                        onChange(choice === original ? null : choice)
                        setOpen(false)
                      }}
                    >
                      <Check
                        className={cn(
                          'size-3.5',
                          (unavailable || choice.worktreeId !== selected.worktreeId) && 'opacity-0'
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className={PICKER_ROW_TITLE_CLASS}>{choice.label}</div>
                        <div
                          dir="rtl"
                          className={cn(PICKER_ROW_SUBTITLE_CLASS, 'text-left font-mono')}
                        >
                          <bdi dir="ltr">{choice.path}</bdi>
                        </div>
                      </div>
                    </CommandItem>
                  ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <p
        id={`${id}-path`}
        className="max-h-16 overflow-y-auto scrollbar-sleek font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]"
      >
        {selected.path}
      </p>
      {unavailable ? (
        <DialogError id={`${id}-error`}>
          {t(
            'components.agentSessionContinuation.workspaceUnavailable',
            'This workspace is unavailable. Choose another destination.'
          )}
        </DialogError>
      ) : null}
    </div>
  )
}
