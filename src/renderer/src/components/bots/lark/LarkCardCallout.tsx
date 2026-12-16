import type { JSX, ReactNode } from 'react'
import { AttentionDot } from '../AttentionDot'

export function LarkCardCallout(p: {
  title: string
  detail: ReactNode
  action?: ReactNode
  spaced?: boolean
  children?: ReactNode
}): JSX.Element {
  return (
    <div
      className={`mb-3 ${p.spaced ? 'space-y-2' : 'space-y-1.5'} rounded-lg border border-border bg-card p-3`}
    >
      <div className="flex items-center gap-2">
        <AttentionDot />
        <p className="min-w-0 flex-1 text-xs font-medium text-foreground">{p.title}</p>
        {p.action}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{p.detail}</p>
      {p.children}
    </div>
  )
}
