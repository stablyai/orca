import React from 'react'

import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import type { LinearProjectMetadataItem } from './linear-project-presentation'

export function LinearProjectPropertyRow({
  label,
  value,
  icon
}: {
  label: string
  value: string
  icon?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="rounded-md border border-border/50 bg-muted/20 px-3 py-2">
      <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className="mt-1 truncate text-sm text-foreground">{value}</div>
    </div>
  )
}

export function LinearProjectMetadataList({
  icon,
  label,
  items,
  children
}: {
  icon?: React.ReactNode
  label: string
  items?: LinearProjectMetadataItem[]
  /** Text too long for the one-line badges of `items`. */
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="min-w-0 rounded-md border border-border/50 bg-muted/20 px-3 py-2">
      <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        {icon}
        {label}
      </div>
      {children ? (
        children
      ) : items?.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {items.map((item) => (
            <Badge key={item.id} variant="outline" className="max-w-full">
              <span className="truncate">{item.label}</span>
            </Badge>
          ))}
        </div>
      ) : (
        <div className="mt-1 text-sm text-muted-foreground">
          {t('auto.components.linear.project.view.surfaces.8bbecb2510', 'None')}
        </div>
      )}
    </div>
  )
}
