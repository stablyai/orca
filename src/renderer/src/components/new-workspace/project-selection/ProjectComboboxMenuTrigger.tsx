import type { ReactNode, Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function ProjectComboboxMenuTrigger({
  ref,
  label,
  searchLabel,
  searchHint,
  open,
  invalid,
  describedBy
}: {
  ref: Ref<HTMLButtonElement>
  label: string
  searchLabel: string
  searchHint: ReactNode
  open: boolean
  invalid: boolean
  describedBy?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <Button
            ref={ref}
            data-project-combobox-root="true"
            type="button"
            variant="choice-chip"
            size="xs"
            aria-label={`${label} · ${t('startPage.projectOrFolder', 'Project or folder')}`}
            aria-describedby={describedBy}
            aria-invalid={invalid || undefined}
            className="h-7"
          >
            {label}
            <ChevronDown className="size-3.5" />
          </Button>
        </PopoverTrigger>
      </TooltipTrigger>
      {open ? null : (
        <TooltipContent side="top">
          <span className="flex items-center gap-2">
            {searchLabel}
            {searchHint}
          </span>
        </TooltipContent>
      )}
    </Tooltip>
  )
}
