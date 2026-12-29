import React from 'react'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { SwitchIndicator } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'

// Radix focuses the row under the pointer, which would end typing in this menu's own search field.
function keepSearchFieldFocus(event: React.PointerEvent): void {
  if (event.currentTarget.closest('[role="menu"]')?.querySelector('input:focus')) {
    event.preventDefault()
  }
}

export function FilterToggleRow({
  icon,
  label,
  ariaLabel,
  checked,
  onChange,
  shortcutLabel,
  indented = false
}: {
  icon: React.ReactNode
  label: string
  /** Full sentence for assistive tech when `label` only reads in visual context. */
  ariaLabel?: string
  checked: boolean
  onChange: (next: boolean) => void
  shortcutLabel?: string
  indented?: boolean
}) {
  return (
    <DropdownMenuItem
      variant="switch"
      role="menuitemcheckbox"
      aria-checked={checked}
      aria-label={ariaLabel}
      onSelect={(event) => {
        event.preventDefault()
        onChange(!checked)
      }}
      onPointerMove={keepSearchFieldFocus}
      onPointerLeave={keepSearchFieldFocus}
      // Only a full click flips a switch, not a mouse press that began on another row.
      onPointerUp={(event) => {
        if (event.pointerType === 'mouse') {
          event.preventDefault()
        }
      }}
      className={cn(
        // Avoid px-* because Tailwind v4 padding-inline outranks physical pl-* indentation.
        'h-auto items-start justify-between',
        indented ? 'pl-7' : 'pl-2'
      )}
    >
      <span
        className={cn(
          'inline-flex items-start gap-2',
          indented ? 'text-muted-foreground' : 'text-foreground'
        )}
      >
        <span className="text-muted-foreground mt-0.5">{icon}</span>
        {label}
      </span>
      <span className="inline-flex items-center gap-2 mt-0.5">
        {shortcutLabel ? <DropdownMenuShortcut>{shortcutLabel}</DropdownMenuShortcut> : null}
        <SwitchIndicator
          checked={checked}
          size="compact"
          className="data-[state=checked]:bg-primary"
        />
      </span>
    </DropdownMenuItem>
  )
}
