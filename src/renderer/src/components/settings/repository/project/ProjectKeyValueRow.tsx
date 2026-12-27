import type React from 'react'
import { cn } from '@/lib/class-names'

type ProjectKeyValueRowProps = {
  label: React.ReactNode
  value: React.ReactNode
  actions?: React.ReactNode
  below?: React.ReactNode
  className?: string
}

export function ProjectKeyValueRow({
  label,
  value,
  actions,
  below,
  className
}: ProjectKeyValueRowProps): React.JSX.Element {
  return (
    <div data-settings-row="" className={cn('@container/project-row py-[9px]', className)}>
      <div className="grid min-h-[26px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 @md/project-row:grid-cols-[14rem_minmax(0,1fr)_auto]">
        <div className="min-w-0">{label}</div>
        <div className="min-w-0 @max-md/project-row:col-span-2 @max-md/project-row:row-start-2">
          {value}
        </div>
        {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
      </div>
      {below ? <div className="mt-1.5">{below}</div> : null}
    </div>
  )
}
