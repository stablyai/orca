import type { JSX, ReactNode } from 'react'
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { optionRowClass, OptionRowValue } from './OptionRowValue'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

type OptionChoice<Id extends string> = {
  id: Id
  readonly label: string
  readonly description: string | null
}

/** An options-menu row ("Sort by  Manual ›") whose submenu picks one choice, each described on hover. */
export function OptionChoiceSubmenu<Id extends string>({
  icon,
  label,
  choices,
  value,
  onChange,
  preserveWorkspaceBoardOpen = false,
  footer
}: {
  icon?: ReactNode
  label: string
  choices: readonly OptionChoice<Id>[]
  value: Id
  onChange: (next: Id) => void
  preserveWorkspaceBoardOpen?: boolean
  footer?: ReactNode
}): JSX.Element {
  const valueLabel = choices.find((choice) => choice.id === value)?.label ?? label
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        <span className={optionRowClass(icon)}>
          <span>{label}</span>
          <OptionRowValue>{valueLabel}</OptionRowValue>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-44"
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const choice = choices.find((candidate) => candidate.id === next)
            if (choice) {
              onChange(choice.id)
            }
          }}
        >
          {choices.map((choice) => {
            const radioItem = (
              <DropdownMenuRadioItem
                key={choice.id}
                value={choice.id}
                // Keep the menu open for comparing modes and toggling properties.
                onSelect={(e) => e.preventDefault()}
              >
                {choice.label}
              </DropdownMenuRadioItem>
            )
            if (!choice.description) {
              return radioItem
            }
            return (
              <Tooltip key={choice.id}>
                <TooltipTrigger asChild>{radioItem}</TooltipTrigger>
                <TooltipContent side="right" sideOffset={6}>
                  {choice.description}
                </TooltipContent>
              </Tooltip>
            )
          })}
        </DropdownMenuRadioGroup>
        {footer ? (
          <>
            <DropdownMenuSeparator />
            {footer}
          </>
        ) : null}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
