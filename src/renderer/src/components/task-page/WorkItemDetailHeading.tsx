import { ChevronLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'

export function WorkItemBreadcrumb({
  backLabel,
  onBack,
  repository,
  number,
  children
}: {
  backLabel: string
  onBack: () => void
  repository?: { owner: string; repo: string } | null
  number: string | number
  children: ReactNode
}) {
  return (
    <div className="flex flex-none items-center gap-2 border-b border-border/60 bg-muted/30 px-6 py-2.5 text-[13px] text-muted-foreground">
      <Button type="button" variant="ghost-muted" size="xs" onClick={onBack} className="-ml-2">
        <ChevronLeft className="size-4" />
        {backLabel}
      </Button>
      {repository && (
        <>
          <span aria-hidden="true">·</span>
          <span className="truncate">
            {repository.owner}
            <span className="mx-1 text-muted-foreground/40">/</span>
            <span className="font-medium text-foreground">{repository.repo}</span>
          </span>
        </>
      )}
      <span className="font-mono">#{number}</span>
      <div className="ml-auto flex shrink-0 items-center gap-1">{children}</div>
    </div>
  )
}

export function WorkItemTitle({
  title,
  number,
  pr
}: {
  title: string
  number: string | number
  pr: boolean
}) {
  return (
    <h1
      className={cn(
        'min-w-0 flex-1 font-medium text-foreground [overflow-wrap:anywhere]',
        pr ? 'min-w-[min(100%,10rem)] text-[26px] leading-snug' : 'text-[28px] leading-tight'
      )}
    >
      {title}
      <span
        className={cn(
          'ml-2',
          pr
            ? 'text-[20px] font-normal text-muted-foreground/70'
            : 'font-light text-muted-foreground'
        )}
      >
        #{number}
      </span>
    </h1>
  )
}
