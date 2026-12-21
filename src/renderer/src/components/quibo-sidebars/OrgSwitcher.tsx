import type React from 'react'
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

export type OrgSwitcherProps = {
  names: string[]
  active: string
  sample?: boolean
  onSwitch: (name: string) => void
  onAddOrg: () => void
}

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?'
}

export function OrgSwitcher({
  names,
  active,
  sample,
  onSwitch,
  onAddOrg
}: OrgSwitcherProps): React.JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-slot="org-switcher"
          aria-label={`Organisation: ${active}`}
          className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="flex size-5 shrink-0 items-center justify-center rounded bg-primary text-2xs font-semibold text-primary-foreground">
            {initial(active)}
          </span>
          <span className="min-w-0 flex-1 truncate">{active}</span>
          {sample ? <span className="text-2xs text-muted-foreground">Sample</span> : null}
          <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-52">
        <DropdownMenuLabel>Organisations</DropdownMenuLabel>
        {names.map((name) => (
          <DropdownMenuItem key={name} onSelect={() => onSwitch(name)}>
            <span className="flex-1 truncate">{name}</span>
            {name === active ? <CheckIcon className="size-3.5" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onAddOrg}>
          <PlusIcon className="size-3.5" />
          Add org
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
