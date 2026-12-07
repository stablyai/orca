import type { ReactNode, Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'

/** The agent field's closed face: an icon, the label and its muted detail. `muted` reads the label as
 *  a placeholder, for a choice that names no agent. */
export function AgentLaunchPickerTriggerLabel({
  icon,
  label,
  detail,
  muted
}: {
  icon: ReactNode
  label: string
  detail?: string
  muted?: boolean
}) {
  return (
    <>
      {icon}
      <span className={cn('min-w-0 flex-1 truncate text-left', muted && 'text-muted-foreground')}>
        {label}
        {detail ? <span className="text-muted-foreground"> · {detail}</span> : null}
      </span>
    </>
  )
}

export function AgentLaunchPickerTrigger({
  triggerRef,
  inline,
  triggerName,
  disabled,
  open,
  settled,
  icon,
  label,
  detail,
  muted,
  onTriggerEnter,
  onTypeahead
}: {
  triggerRef: Ref<HTMLButtonElement>
  inline?: boolean
  triggerName: string
  disabled?: boolean
  open: boolean
  settled: boolean
  icon: ReactNode
  label: string
  detail?: string
  muted?: boolean
  onTriggerEnter?: () => void
  onTypeahead: (key: string) => void
}) {
  return (
    <DropdownMenuTrigger asChild>
      <Button
        ref={triggerRef}
        type="button"
        data-agent-launch-picker-trigger="true"
        // Why: the name carries the shown choice, as screen readers and voice control read it.
        aria-label={inline ? undefined : triggerName}
        variant="outline"
        size={inline ? 'xs' : 'default'}
        className={inline ? 'min-w-0 max-w-full' : 'w-full min-w-0'}
        disabled={disabled || !settled}
        onKeyDown={(event) => {
          if (open) {
            return
          }
          if (event.key === 'Enter' && onTriggerEnter) {
            event.preventDefault()
            event.stopPropagation()
            onTriggerEnter()
            return
          }
          if (
            settled &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            event.key.length === 1 &&
            /\S/.test(event.key)
          ) {
            event.preventDefault()
            onTypeahead(event.key)
          }
        }}
      >
        <AgentLaunchPickerTriggerLabel icon={icon} label={label} detail={detail} muted={muted} />
        <ChevronDown className={inline ? 'size-3 opacity-60' : 'size-3.5 text-muted-foreground'} />
      </Button>
    </DropdownMenuTrigger>
  )
}
