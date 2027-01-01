import { Check } from 'lucide-react'
import { cn } from '@/lib/class-names'

/** A scope above the project list; while it is chosen, picking a project or all projects leaves it. */
export type TaskProjectSourceScopeOption = {
  label: string
  detail: string
  selected: boolean
  onSelect: () => void
}

export function TaskProjectSourceScopeRow({
  option,
  onHover
}: {
  option: TaskProjectSourceScopeOption
  onHover: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={option.selected}
      onClick={option.onSelect}
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={onHover}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
    >
      <Check
        className={cn('size-3 text-muted-foreground', option.selected ? 'opacity-70' : 'opacity-0')}
      />
      <div className="min-w-0 flex-1">
        <span>{option.label}</span>
        <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{option.detail}</p>
      </div>
    </button>
  )
}
