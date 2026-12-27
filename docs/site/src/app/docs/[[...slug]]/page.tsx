import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ArrowLeft, ArrowRight, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { findNeighbour, findParent } from 'fumadocs-core/page-tree'
import { Prose } from '@/components/docs/prose'
import { PageActions, TableOfContents, type TocHeading } from '@/components/docs/TableOfContents'
import { getMDXComponents } from '@/mdx-components'
import { source } from '@/lib/source'
import {
  extractFaqItems,
  getDocGithubEditUrl,
  getDocLastModified,
  getDocRawMarkdownPath
} from '@/lib/docs-metadata'
import { buildDocJsonLd, serializeJsonLd, type BreadcrumbItem } from '@/lib/docs-jsonld'

const siteUrl = 'https://orca.dev'

export const dynamicParams = false

export function generateStaticParams() {
  return source.generateParams()
}

export async function generateMetadata({
  params
}: {
  params: Promise<{ slug?: string[] }>
}): Promise<Metadata> {
  const { slug } = await params
  const page = source.getPage(slug)
  if (!page) {
    return {}
  }
  const { title, description, keywords } = page.data
  const resolvedDescription = description ?? `${title} — Orca documentation.`
  const ogImagePath = slug && slug.length > 0 ? `/docs/og/${slug.join('/')}` : '/docs/og'
  const lastModified = getDocLastModified(page.path).toISOString()

  return {
    title: `${title} — Orca Docs`,
    description: resolvedDescription,
    keywords,
    alternates: { canonical: `${siteUrl}${page.url}` },
    openGraph: {
      type: 'article',
      modifiedTime: lastModified,
      title: `${title} — Orca Docs`,
      description: resolvedDescription,
      url: `${siteUrl}${page.url}`,
      siteName: 'Orca',
      images: [
        {
          url: ogImagePath,
          width: 1200,
          height: 630,
          alt: `${title} — Orca Docs`
        }
      ]
    },
    twitter: {
      card: 'summary_large_image',
      site: '@orca_build',
      creator: '@orca_build',
      title: `${title} — Orca Docs`,
      description: resolvedDescription,
      images: [ogImagePath]
    }
  }
}

function getSectionInfo(url: string): { name: string; indexUrl?: string } | undefined {
  const parent = findParent(source.pageTree, url)
  if (parent?.type === 'folder' && parent.name) {
    return {
      name: String(parent.name),
      indexUrl: parent.index?.url
    }
  }
  return undefined
}

function reactNodeToText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(reactNodeToText).join('')
  }
  if (node && typeof node === 'object' && 'props' in node) {
    const props = node.props
    if (props && typeof props === 'object' && 'children' in props) {
      return reactNodeToText(props.children)
    }
  }
  return ''
}

function extractTocHeadings(toc: unknown): TocHeading[] {
  if (!Array.isArray(toc)) {
    return []
  }
  const headings: TocHeading[] = []
  for (const item of toc) {
    if (
      item &&
      typeof item === 'object' &&
      'url' in item &&
      'title' in item &&
      'depth' in item &&
      typeof item.url === 'string' &&
      typeof item.depth === 'number'
    ) {
      const id = item.url.replace(/^#/, '')
      const titleText = reactNodeToText(item.title).trim()
      if (id && titleText) {
        headings.push({ id, title: titleText, depth: item.depth })
      }
    }
  }
  return headings
}

export default async function DocsPage({ params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params
  const page = source.getPage(slug)
  if (!page) {
    notFound()
  }

  const MdxBody = page.data.body
  const { previous, next } = findNeighbour(source.pageTree, page.url)
  const section = getSectionInfo(page.url)
  const sectionName = section?.name
  const headings = extractTocHeadings(page.data.toc)
  const githubEditUrl = getDocGithubEditUrl(page.path)
  const rawMarkdownPath = getDocRawMarkdownPath(slug)
  const lastModified = getDocLastModified(page.path)
  const ogImagePath = slug && slug.length > 0 ? `/docs/og/${slug.join('/')}` : '/docs/og'
  const isIndexPage = page.url === '/docs'

  // Only include folder crumbs that have a real URL so every non-final BreadcrumbList item has `item`.
  const hasLinkedSection = Boolean(section?.indexUrl && section.indexUrl !== page.url)
  const breadcrumbs: BreadcrumbItem[] = [
    { name: 'Orca', url: siteUrl },
    { name: 'Docs', url: `${siteUrl}/docs` },
    ...(hasLinkedSection && section?.indexUrl
      ? [{ name: section.name, url: `${siteUrl}${section.indexUrl}` }]
      : []),
    ...(!isIndexPage ? [{ name: page.data.title, url: `${siteUrl}${page.url}` }] : [])
  ]

  const faqItems = page.url === '/docs/troubleshooting' ? extractFaqItems(page.path) : undefined

  const jsonLd = buildDocJsonLd({
    title: page.data.title,
    description: page.data.description ?? `${page.data.title} — Orca documentation.`,
    url: page.url,
    ogImagePath,
    dateModified: lastModified,
    keywords: page.data.keywords,
    breadcrumbs,
    isIndexPage,
    faqItems
  })

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <div className="flex items-start gap-10">
        <article className="min-w-0 flex-1 max-w-[820px]">
          <header className="mb-8">
            {!isIndexPage && (
              <nav
                aria-label="Breadcrumb"
                className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
              >
                <Link href="/docs" className="transition-colors hover:text-foreground">
                  Docs
                </Link>
                {sectionName && (
                  <>
                    <ChevronRight className="size-3 text-muted-foreground/60" aria-hidden="true" />
                    {hasLinkedSection && section?.indexUrl ? (
                      <Link
                        href={section.indexUrl}
                        className="transition-colors hover:text-foreground"
                      >
                        {sectionName}
                      </Link>
                    ) : (
                      <span>{sectionName}</span>
                    )}
                  </>
                )}
              </nav>
            )}
            <h1 className="mb-3 text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
              {page.data.title}
            </h1>
            {page.data.description && (
              <p className="max-w-2xl text-lg leading-relaxed text-muted-foreground">
                {page.data.description}
              </p>
            )}
          </header>

          <Prose>
            <MdxBody components={getMDXComponents()} />
          </Prose>

          <div className="mt-12 border-t border-border/70 pt-5 xl:hidden">
            <PageActions githubEditUrl={githubEditUrl} rawMarkdownPath={rawMarkdownPath} />
          </div>

          <nav
            className="mt-10 flex flex-col items-stretch justify-between gap-3 border-t border-border/70 pt-8 text-sm sm:flex-row sm:items-center sm:gap-4 xl:mt-16"
            aria-label="Page navigation"
          >
            {previous ? (
              <Link
                href={previous.url}
                prefetch={false}
                className="group flex-1 rounded-lg border border-border bg-card/50 p-4 transition-colors hover:border-ring/50 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <div className="mb-1 flex items-center gap-1.5 text-[13px] text-muted-foreground">
                  <ArrowLeft className="size-3.5" aria-hidden="true" />
                  Previous
                </div>
                <div className="font-medium text-foreground/90 transition-colors group-hover:text-foreground">
                  {previous.name}
                </div>
              </Link>
            ) : (
              <div className="flex-1" />
            )}
            {next ? (
              <Link
                href={next.url}
                prefetch={false}
                className="group flex-1 rounded-lg border border-border bg-card/50 p-4 text-right transition-colors hover:border-ring/50 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <div className="mb-1 flex items-center justify-end gap-1.5 text-[13px] text-muted-foreground">
                  Next
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </div>
                <div className="font-medium text-foreground/90 transition-colors group-hover:text-foreground">
                  {next.name}
                </div>
              </Link>
            ) : (
              <div className="flex-1" />
            )}
          </nav>
        </article>

        <TableOfContents
          headings={headings}
          githubEditUrl={githubEditUrl}
          rawMarkdownPath={rawMarkdownPath}
        />
      </div>
    </>
  )
}
