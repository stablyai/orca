'use client'

import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, ExternalLink, FileText } from 'lucide-react'
import { cn } from '@/lib/class-names'

export type TocHeading = {
  id: string
  title: string
  depth: number
}

export function PageActions({
  githubEditUrl,
  rawMarkdownPath,
  compact = false
}: {
  githubEditUrl: string
  rawMarkdownPath: string
  compact?: boolean
}) {
  const [copied, setCopied] = useState(false)

  async function copyMarkdown() {
    try {
      const response = await fetch(rawMarkdownPath)
      if (!response.ok) {
        return
      }
      const text = await response.text()
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // Ignore clipboard failures in restricted browser contexts.
    }
  }

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-3 text-xs text-muted-foreground',
        compact && 'flex-col items-start gap-2'
      )}
    >
      <a
        href={githubEditUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
      >
        <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
        Edit this page on GitHub
      </a>
      <button
        type="button"
        onClick={copyMarkdown}
        className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground"
      >
        {copied ? (
          <Check className="size-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        {copied ? 'Copied Markdown' : 'Copy page as Markdown'}
      </button>
      <a
        href={rawMarkdownPath}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
      >
        <FileText className="size-3.5 shrink-0" aria-hidden="true" />
        View raw Markdown
      </a>
    </div>
  )
}

export function TableOfContents({
  headings,
  githubEditUrl,
  rawMarkdownPath
}: {
  headings: TocHeading[]
  githubEditUrl: string
  rawMarkdownPath: string
}) {
  const filtered = useMemo(() => headings.filter((h) => h.depth >= 2 && h.depth <= 3), [headings])
  const [activeId, setActiveId] = useState<string>(filtered[0]?.id ?? '')

  useEffect(() => {
    if (filtered.length === 0) {
      return
    }
    const elements = filtered
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => el !== null)
    if (elements.length === 0) {
      return
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting)
        if (visible.length > 0) {
          visible.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
          const firstId = visible[0]?.target.id
          if (firstId) {
            setActiveId(firstId)
          }
        }
      },
      { rootMargin: '-88px 0px -65% 0px', threshold: 0 }
    )

    for (const el of elements) {
      observer.observe(el)
    }
    return () => observer.disconnect()
  }, [filtered])

  return (
    <aside aria-label="On this page" className="hidden w-56 shrink-0 xl:block">
      <div className="sticky top-24 max-h-[calc(100vh-7rem)] overflow-y-auto pe-2 pb-10">
        {filtered.length > 0 && (
          <div className="mb-6">
            <div className="mb-3 text-xs font-medium text-foreground">On this page</div>
            <ul className="space-y-1.5 border-s border-border text-[13px] leading-snug">
              {filtered.map((heading) => {
                const isActive = heading.id === activeId
                return (
                  <li key={heading.id}>
                    <a
                      href={`#${heading.id}`}
                      onClick={() => setActiveId(heading.id)}
                      className={cn(
                        '-ms-px block border-s py-0.5 transition-colors',
                        heading.depth === 3 ? 'ps-5' : 'ps-3',
                        isActive
                          ? 'border-foreground font-medium text-foreground'
                          : 'border-transparent text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground'
                      )}
                    >
                      {heading.title}
                    </a>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        <div className={cn(filtered.length > 0 && 'border-t border-border pt-4')}>
          <PageActions githubEditUrl={githubEditUrl} rawMarkdownPath={rawMarkdownPath} compact />
        </div>
      </div>
    </aside>
  )
}
