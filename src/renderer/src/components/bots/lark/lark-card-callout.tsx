import { AttentionDot } from '../AttentionDot'

/** The card's coloured notice: a title with an optional action, a detail line, and optional children. */
export function LarkCardCallout(p: {
  title: string
  detail: React.ReactNode
  action?: React.ReactNode
  spaced?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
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
