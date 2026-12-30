import type { ReactNode } from 'react'
import { DocsLayout } from 'fumadocs-ui/layouts/docs'
import { DocsHeader } from '@/components/layout/DocsHeader'
import { DocsFooter } from '@/components/layout/DocsFooter'
import SearchTrigger from '@/components/docs/SearchTrigger'
import DocsMobileNav from '@/components/docs/DocsMobileNav'
import EmptyDocsNavTitle from '@/components/docs/EmptyDocsNavTitle'
import { source } from '@/lib/source'

export default function DocsSegmentLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground selection:bg-foreground/20 selection:text-foreground">
      <DocsHeader />
      <DocsLayout
        tree={source.pageTree}
        nav={{ enabled: false }}
        searchToggle={{ enabled: false }}
        themeSwitch={{ enabled: false }}
        slots={{ navTitle: EmptyDocsNavTitle }}
        sidebar={{
          collapsible: false,
          prefetch: false,
          banner: <SearchTrigger key="docs-search-trigger" />,
          className: 'border-e-border/70 bg-transparent [&_#nd-sidebar]:bg-transparent'
        }}
        containerProps={{
          className: 'mt-16 flex-1 [--fd-banner-height:4rem]'
        }}
      >
        <main className="mx-auto min-w-0 w-full max-w-[1120px] px-4 pb-20 pt-6 [grid-area:main] sm:px-6 md:px-8 md:pb-24">
          <DocsMobileNav />
          {children}
        </main>
      </DocsLayout>
      <DocsFooter />
    </div>
  )
}
