import { cn } from '@/lib/class-names'

/** Icon, words, and buttons centered on the first line; an action that doesn't fit drops below the words. */
export function NativeChatNoticeLine({
  icon,
  text,
  textClassName,
  action,
  controls,
  className
}: {
  icon: React.ReactNode
  text: React.ReactNode
  textClassName?: string
  action?: React.ReactNode
  /** Icon buttons that stay on the first line. */
  controls?: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div className={cn('flex min-w-0 items-start gap-2 text-xs', className)}>
      <span aria-hidden className="flex h-6 shrink-0 items-center [&_svg]:size-3.5">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-2 gap-y-1">
        <p
          className={cn(
            'min-w-0 max-w-full flex-auto select-text py-0.5 leading-5 [overflow-wrap:anywhere]',
            textClassName
          )}
        >
          {text}
        </p>
        {action}
      </div>
      {controls ? <div className="flex shrink-0 items-center">{controls}</div> : null}
    </div>
  )
}
