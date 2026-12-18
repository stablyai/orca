// Drawn diagram sizes by source, so after a restart a diagram holds its final height while the renderer loads.
import { hashMarkdownContent } from '../../../../../shared/editor/markdown/mobile-markdown-document'
import { setWithLRU } from '../model-lifetime/retention/editor-view-state-cache'

export type MermaidDiagramSize = { width: number; height: number }

const STORAGE_KEY = 'orca.mermaid.peleDiagramSizes'
// Sizes the previous renderer drew; they no longer match.
const RETIRED_STORAGE_KEY = 'orca.mermaid.diagramSizes'
const MAX_ENTRIES = 2000
const PERSIST_DELAY_MS = 1000

let sizes: Map<string, MermaidDiagramSize> | null = null
let persistTimer: ReturnType<typeof setTimeout> | null = null

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function loadSizes(): Map<string, MermaidDiagramSize> {
  if (sizes) {
    return sizes
  }
  sizes = new Map()
  try {
    window.localStorage.removeItem(RETIRED_STORAGE_KEY)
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

export function readMermaidDiagramSize(content: string): MermaidDiagramSize | null {
  return loadSizes().get(hashMarkdownContent(content)) ?? null
}

export function rememberMermaidDiagramSize(content: string, size: MermaidDiagramSize): void {
  if (!isPositiveFinite(size.width) || !isPositiveFinite(size.height)) {
    return
  }
  const cache = loadSizes()
  const key = hashMarkdownContent(content)
  const previous = cache.get(key)
  setWithLRU(cache, key, { width: size.width, height: size.height }, MAX_ENTRIES)
  if (previous?.width !== size.width || previous?.height !== size.height) {
    schedulePersist()
  }
}
