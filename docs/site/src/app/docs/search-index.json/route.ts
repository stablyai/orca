import type { Node } from 'fumadocs-core/page-tree'
import { source } from '@/lib/source'
import { markdownToPlainText } from '@/lib/search/markdown-to-plain-text'
import type { SearchPage, SearchSection } from '@/lib/search/search-docs'

export const dynamic = 'force-static'

function collectBreadcrumbs(
  nodes: Node[],
  parents: string[],
  byUrl: Map<string, string[]>
): Map<string, string[]> {
  let current = parents
  for (const node of nodes) {
    if (node.type === 'separator') {
      current = node.name ? [...parents, String(node.name)] : parents
    } else if (node.type === 'folder') {
      const folderPath = [...parents, String(node.name)]
      if (node.index) {
        byUrl.set(node.index.url, folderPath)
      }
      collectBreadcrumbs(node.children, folderPath, byUrl)
    } else if (!byUrl.has(node.url)) {
      byUrl.set(node.url, current)
    }
  }
  return byUrl
}

export function GET(): Response {
  const breadcrumbs = collectBreadcrumbs(source.pageTree.children, [], new Map())
  const pages = source.getPages().map((page): SearchPage => {
    const { headings, contents } = page.data.structuredData
    const textFor = (id?: string) =>
      contents
        .filter((content) => content.heading === id)
        .map((content) => markdownToPlainText(content.content))
        .filter(Boolean)
        .join(' ')
    const sections: SearchSection[] = [
      { text: textFor(undefined) },
      ...headings.map(({ id, content }) => ({
        id,
        heading: markdownToPlainText(content),
        text: textFor(id)
      }))
    ]
    return {
      url: page.url,
      title: page.data.title,
      description: page.data.description ?? '',
      breadcrumbs: breadcrumbs.get(page.url) ?? [],
      keywords: page.data.keywords ?? [],
      sections
    }
  })
  return Response.json(pages)
}
