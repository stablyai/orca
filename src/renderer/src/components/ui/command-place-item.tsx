import { Check } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { cn } from '@/lib/class-names'

/** A search menu's row: its icon, its name, and what tells it apart at the end. */
export function CommandPlaceItem({
  id,
  icon,
  title,
  detail,
  emphasis = false,
  selected = false,
  reserveSettings,
  onSelect
}: {
  id: string
  icon: React.ReactNode
  title: React.ReactNode
  detail?: React.ReactNode
  emphasis?: boolean
  selected?: boolean
  reserveSettings?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <CommandItem value={id} selection="subtle" density="search" onSelect={onSelect}>
      <span className={emphasis ? undefined : 'text-muted-foreground'}>{icon}</span>
      <span className={cn('flex min-w-0 flex-1 gap-1.5', reserveSettings && 'mr-7')}>
        <span className={cn('max-w-full shrink-0 truncate', emphasis && 'font-medium')}>
          {title}
        </span>
        {detail ? (
          <span className="ml-auto min-w-0 truncate text-xs leading-4 text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {selected ? <Check className="size-3.5 text-muted-foreground" /> : null}
    </CommandItem>
  )
}
