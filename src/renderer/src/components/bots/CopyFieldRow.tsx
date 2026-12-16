import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { cn } from '@/lib/class-names'

export function CopyFieldRow(p: {
  text: string
  label: string
  wrap?: boolean
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <span
        title={p.text}
        className={cn(
          'flex min-h-8 min-w-0 flex-1 items-center rounded-md border border-border bg-muted/60 px-2.5 font-mono text-2xs text-muted-foreground',
          p.wrap ? 'py-1 whitespace-pre-wrap break-all' : 'h-8 truncate'
        )}
      >
        {p.text}
      </span>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-card">
        <CopyTextButton text={p.text} label={p.label} />
      </span>
    </div>
  )
}
