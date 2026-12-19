import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'

export function SkillSetupRow({
  checklist = false,
  title,
  description,
  actions,
  error,
  children,
  className
}: {
  checklist?: boolean
  title: ReactNode
  description?: ReactNode
  actions: ReactNode
  error?: string | null
  children?: ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div
      data-settings-row={checklist ? undefined : ''}
      className={cn('min-w-0', !checklist && 'py-2.5', className)}
    >
      <div
        className={cn(
          'flex justify-between gap-4',
          checklist ? 'flex-wrap items-start gap-y-2' : 'items-center'
        )}
      >
        <div className={cn('min-w-0', checklist ? 'flex-[1_1_16rem]' : 'flex-1')}>
          <p className={cn('text-sm', checklist && 'font-medium')}>{title}</p>
          {description ? (
            <p className="mt-0.5 text-settings-detail text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {checklist ? <div className="max-w-full">{actions}</div> : actions}
      </div>
      {error ? (
        <p className="mt-1 text-settings-detail text-destructive wrap-anywhere">{error}</p>
      ) : null}
      {children}
    </div>
  )
}
