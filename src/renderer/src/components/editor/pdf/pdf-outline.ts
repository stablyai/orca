import type { PDFDocumentProxy } from 'pdfjs-dist'

export type PdfOutlineItem = {
  id: string
  title: string
  pageNumber?: number
  children: PdfOutlineItem[]
}

type OutlineSource = Pick<
  PDFDocumentProxy,
  'numPages' | 'getOutline' | 'getDestination' | 'getPageIndex'
>
type OutlineNode = Awaited<ReturnType<OutlineSource['getOutline']>>[number]

const MAX_DEPTH = 12

async function resolvePage(
  pdf: OutlineSource,
  { dest, url, unsafeUrl }: OutlineNode,
  signal: AbortSignal
): Promise<number | undefined> {
  signal.throwIfAborted()
  if (url || unsafeUrl) {
    return undefined
  }
  try {
    const destination = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
    signal.throwIfAborted()
    const target: unknown = destination?.[0]
    let index = -1
    if (typeof target === 'number') {
      index = target
    } else if (
      target &&
      typeof target === 'object' &&
      'num' in target &&
      typeof target.num === 'number' &&
      'gen' in target &&
      typeof target.gen === 'number'
    ) {
      index = await pdf.getPageIndex({ num: target.num, gen: target.gen })
    }
    return Number.isInteger(index) && index >= 0 && index < pdf.numPages ? index + 1 : undefined
  } catch {
    return undefined
  } finally {
    signal.throwIfAborted()
  }
}

export async function readPdfOutline(
  pdf: OutlineSource,
  signal: AbortSignal
): Promise<PdfOutlineItem[]> {
  signal.throwIfAborted()
  const outline = await pdf.getOutline()
  signal.throwIfAborted()

  const read = (nodes: OutlineNode[], depth: number, prefix: string): Promise<PdfOutlineItem[]> =>
    Promise.all(
      nodes.map(async (node, index) => {
        const id = `${prefix}${index}`
        const [pageNumber, children] = await Promise.all([
          resolvePage(pdf, node, signal),
          depth < MAX_DEPTH ? read(node.items ?? [], depth + 1, `${id}.`) : []
        ])
        return { id, title: node.title.replace(/[\s\0]+/g, ' ').trim(), pageNumber, children }
      })
    )

  const items = await read(outline ?? [], 1, '')
  signal.throwIfAborted()
  return items
}

export function findActivePdfOutlineId(
  items: PdfOutlineItem[],
  currentPage: number
): string | null {
  let activeId: string | null = null
  let activePage = 0
  const visit = (entries: PdfOutlineItem[]): void => {
    for (const { id, pageNumber, children } of entries) {
      if (pageNumber !== undefined && pageNumber <= currentPage && pageNumber >= activePage) {
        activeId = id
        activePage = pageNumber
      }
      visit(children)
    }
  }
  visit(items)
  return activeId
}
