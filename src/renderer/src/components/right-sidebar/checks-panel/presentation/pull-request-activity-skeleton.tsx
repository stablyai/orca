import React from 'react'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
import { useTranslate } from '@/i18n/use-translate'

function Row({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex h-[18px] items-center gap-2">
      <SkeletonBar tone="muted" shape="circle" className="size-4 shrink-0" />
      {children}
      <SkeletonBar tone="muted" className="ms-auto h-3 w-10" />
    </div>
  )
}

/** Three event-shaped rows, spaced like the feed, while the reads that decide its rows load. */
export function PullRequestActivitySkeleton(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={t('sidebar.loadingActivity', 'Loading activity…')}
      className="flex min-w-0 flex-col gap-2.5"
    >
      <Row>
        <SkeletonBar tone="muted" className="h-3 w-[150px]" />
      </Row>
      <Row>
        <SkeletonBar tone="muted" className="h-3 w-[104px]" />
      </Row>
      <Row>
        <SkeletonBar tone="muted" className="h-3 w-32" />
      </Row>
    </div>
  )
}
