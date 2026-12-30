import type { ReactNode } from 'react'
import { PopoverClose, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { ChevronDown, Check, UserRound, LoaderCircle, Clock3 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { LinearMember } from '../../../../../../shared/linear/workspace-types'

export function LinearProjectFieldTrigger({
  disabled,
  children
}: {
  disabled: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        disabled={disabled}
        className="flex items-center gap-1.5 rounded-md border border-border/80 bg-muted/15 px-2 py-1 text-xs text-foreground/80 transition-colors hover:bg-muted/50 active:bg-muted disabled:opacity-50"
      >
        {children}
        <ChevronDown className="size-3 text-muted-foreground/70" />
      </button>
    </PopoverTrigger>
  )
}

export function LinearProjectFieldOptions({
  title,
  loading,
  children
}: {
  title: string
  loading: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <PopoverContent align="start" className="w-64" wheelScroll>
      <div className="mx-1 mt-1 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {title}
      </div>
      {loading ? (
        <div className="mx-1 mb-1 flex items-center justify-center p-4">
          <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="mx-1 mb-1 max-h-64 overflow-y-auto scrollbar-sleek">{children}</div>
      )}
    </PopoverContent>
  )
}

export function LinearProjectFieldOption({
  selected,
  onSelect,
  closeOnSelect = false,
  labelClassName = 'flex min-w-0 items-center gap-2',
  checkClassName = 'size-3 flex-none',
  children
}: {
  selected: boolean
  onSelect: () => void
  closeOnSelect?: boolean
  labelClassName?: string
  checkClassName?: string
  children: ReactNode
}): React.JSX.Element {
  const className = cn(
    'flex w-full items-center justify-between rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted',
    selected ? 'bg-muted font-medium text-foreground' : 'text-foreground/80'
  )
  const content = (
    <>
      <span className={labelClassName}>{children}</span>
      {selected ? <Check className={checkClassName} /> : null}
    </>
  )
  if (closeOnSelect) {
    return (
      <PopoverClose type="button" onClick={() => onSelect()} className={className}>
        {content}
      </PopoverClose>
    )
  }
  return (
    <button type="button" onClick={() => onSelect()} className={className}>
      {content}
    </button>
  )
}

export function LinearProjectMemberLabel({ member }: { member: LinearMember }): React.JSX.Element {
  return (
    <>
      {member.avatarUrl ? (
        <img
          src={member.avatarUrl}
          alt={member.displayName}
          className="size-3.5 flex-none rounded-full"
        />
      ) : (
        <UserRound className="size-3.5 flex-none text-muted-foreground opacity-70 forced-colors:opacity-100" />
      )}
      <span className="truncate">{member.displayName}</span>
    </>
  )
}

export function LinearProjectDateField({
  label,
  inputLabel,
  value,
  onChange,
  disabled
}: {
  label: string
  inputLabel: string
  value: string
  onChange: (value: string) => void
  disabled: boolean
}): React.JSX.Element {
  return (
    <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1 text-xs text-foreground transition-colors hover:bg-muted/50 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
      <Clock3 className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <input
        type="date"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="h-5 min-w-[6.75rem] cursor-pointer border-none bg-transparent p-0 text-xs text-foreground outline-none disabled:cursor-not-allowed"
        aria-label={inputLabel}
      />
    </label>
  )
}
