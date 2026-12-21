import type React from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'

export type RightBarField = { label: string; value: string }

export type RightBarSelection = {
  kind: string
  title: string
  fields: RightBarField[]
}

export const RIGHT_BAR_WIDTH = 280

export function RightBar({
  selection,
  onClose
}: {
  selection: RightBarSelection | null
  onClose?: () => void
}): React.JSX.Element | null {
  if (!selection) {
    return null
  }
  return (
    <aside
      data-slot="right-bar"
      aria-label="Details"
      style={{ width: RIGHT_BAR_WIDTH }}
      className="flex h-full shrink-0 flex-col border-l border-border bg-background"
    >
      <header className="flex items-start justify-between gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0">
          <div className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
            {selection.kind}
          </div>
          <div className="truncate text-sm font-medium text-foreground">{selection.title}</div>
        </div>
        <Button variant="ghost" size="icon-xs" aria-label="Close details" onClick={onClose}>
          <X />
        </Button>
      </header>
      <dl className="flex flex-col gap-2 overflow-y-auto scrollbar-sleek px-3 py-3">
        {selection.fields.map((field) => (
          <div key={field.label} className="flex flex-col gap-0.5">
            <dt className="text-2xs text-muted-foreground">{field.label}</dt>
            <dd className="text-[13px] text-foreground">{field.value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  )
}
