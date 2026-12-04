// Rendered diagram sizes by source and theme, so a remounted diagram holds its final height while Mermaid re-renders.
import { hashMarkdownContent } from '../../../../../shared/editor/markdown/mobile-markdown-document'
import { setWithLRU } from '../model-lifetime/retention/editor-view-state-cache'

export type MermaidDiagramSize = { width: number; height: number }

const STORAGE_KEY = 'orca.mermaid.diagramSizes'
const MAX_ENTRIES = 2000
const PERSIST_DELAY_MS = 1000

let sizes: Map<string, MermaidDiagramSize> | null = null
let persistTimer: ReturnType<typeof setTimeout> | null = null

function diagramKey(content: string, isDark: boolean): string {
  return `${isDark ? 'dark' : 'light'}:${hashMarkdownContent(content)}`
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function loadSizes(): Map<string, MermaidDiagramSize> {
  if (sizes) {
    return sizes
  }
  sizes = new Map()
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (Array.isArray(stored)) {
      for (const entry of stored) {
        if (Array.isArray(entry) && typeof entry[0] === 'string') {
          const [key, width, height] = entry
          if (isPositiveFinite(width) && isPositiveFinite(height)) {
            sizes.set(key, { width, height })
          }
        }
      }
    }
  } catch {}
  return sizes
}

function schedulePersist(): void {
  if (persistTimer !== null) {
    return
  }
  persistTimer = setTimeout(() => {
    persistTimer = null
    const entries = [...loadSizes()].map(([key, size]) => [key, size.width, size.height])
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
    } catch {}
  }, PERSIST_DELAY_MS)
}

/** Mermaid sizes its root SVG from the viewBox, so its width and height fix the diagram's height at any column width. */
function parseMermaidSvgSize(svg: string): MermaidDiagramSize | null {
  const viewBox = /<svg\b[^>]*?\sviewBox="([^"]+)"/i.exec(svg)?.[1]
  const [, , width, height] = (viewBox ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  return isPositiveFinite(width) && isPositiveFinite(height) ? { width, height } : null
}

export function readMermaidDiagramSize(
  content: string,
  isDark: boolean
): MermaidDiagramSize | null {
  return loadSizes().get(diagramKey(content, isDark)) ?? null
}

export function rememberMermaidDiagramSize(content: string, isDark: boolean, svg: string): void {
  const size = parseMermaidSvgSize(svg)
  if (!size) {
    return
  }
  const cache = loadSizes()
  const key = diagramKey(content, isDark)
  const previous = cache.get(key)
  setWithLRU(cache, key, size, MAX_ENTRIES)
  if (previous?.width !== size.width || previous?.height !== size.height) {
    schedulePersist()
  }
}
