import type { JSX } from 'react'
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem
} from '@/components/ui/dropdown-menu'

/** An options-menu section with every choice in view, one checked. */
export function OptionChoiceList<Id extends string>({
  label,
  choices,
  value,
  onChange
}: {
  label: string
  choices: readonly { id: Id; readonly label: string }[]
  value: Id
  onChange: (next: Id) => void
}): JSX.Element {
  return (
    <DropdownMenuRadioGroup
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        const choice = choices.find((candidate) => candidate.id === next)
        if (choice && choice.id !== value) {
          onChange(choice.id)
        }
      }}
    >
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {choices.map((choice) => (
        <DropdownMenuRadioItem
          key={choice.id}
          value={choice.id}
          indicator="check-end"
          // Keep the menu open: the list behind it changes as you choose.
          onSelect={(event) => event.preventDefault()}
        >
          {choice.label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}
