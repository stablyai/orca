import { Terminal } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import type { CustomTerminalAgentMenuOption } from '@/lib/agent-session/launch/custom-terminal/custom-terminal-agent-menu'

export function CustomTerminalMenuDropdownItems({
  options,
  onLaunch,
  disabled = false
}: {
  options: readonly CustomTerminalAgentMenuOption[]
  onLaunch: (option: CustomTerminalAgentMenuOption) => void
  disabled?: boolean
}): React.JSX.Element | null {
  if (options.length === 0) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      {options.map((option) => (
        <DropdownMenuItem
          key={option.id}
          variant="launch"
          disabled={disabled}
          onSelect={() => onLaunch(option)}
        >
          <Terminal className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{option.label}</span>
          <span className="max-w-48 truncate text-xs font-normal text-muted-foreground">
            {option.command}
          </span>
        </DropdownMenuItem>
      ))}
    </>
  )
}
