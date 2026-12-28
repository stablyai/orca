import { cn } from '@/lib/class-names'

const bar = 'shrink-0 rounded bg-muted-foreground/15'

/** Holds the pull request page's place while a linked review is read for the first time. */
export function PullRequestPageSkeleton({ label }: { label: string }): React.JSX.Element {
  return (
    <div className="min-h-0 flex-1 overflow-hidden px-3 py-2">
      <span role="status" className="sr-only">
        {label}
      </span>
      <div aria-hidden="true">
        <div className="flex h-8 items-center justify-between">
          <span className={cn(bar, 'h-3 w-14')} />
          <span className={cn(bar, 'h-8 w-20 rounded-md')} />
        </div>
        <div className={cn(bar, 'mt-3 h-4 w-11/12')} />
        <div className={cn(bar, 'mt-2 h-4 w-3/5')} />
        <div className={cn(bar, 'mt-4 h-3 w-2/5')} />
        <div className={cn(bar, 'mt-8 h-3 w-full')} />
        <div className={cn(bar, 'mt-3 h-3 w-10/12')} />
        <div className={cn(bar, 'mt-3 h-3 w-7/12')} />
      </div>
    </div>
  )
}
