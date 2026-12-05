// One status word beside a look's line: "need" when the owner should step in, "warn" for trouble that
// keeps coming back but may clear on its own, else a neutral "info" note.
// TODO: switch to the bot-run-failure severity tokens once that design lands on main.
import { CircleAlert, Info, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/class-names'

export function LookStatusToken({
  severity,
  children,
  className
}: {
  severity: 'need' | 'warn' | 'info'
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  const Icon = severity === 'need' ? CircleAlert : severity === 'warn' ? TriangleAlert : Info
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-[11px] font-medium leading-4 whitespace-nowrap',
        severity === 'need'
          ? 'bg-destructive/10 text-destructive'
          : severity === 'warn'
            ? 'bg-status-warning-background text-status-warning-text'
            : 'bg-muted text-muted-foreground',
        className
      )}
    >
      <Icon className="size-3" aria-hidden />
      {children}
    </span>
  )
}
