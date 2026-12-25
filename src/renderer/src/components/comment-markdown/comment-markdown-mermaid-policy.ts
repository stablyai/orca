import { createContext, type ReactNode } from 'react'
import type { MermaidDiagramFrame } from '@/components/editor/diagrams/MermaidBlock'

export const CommentMarkdownMermaidContext = createContext(true)
/** Drawn under a diagram; `code` is the source block the diagram stands in for. */
export type MermaidDrawnSourceRenderer = (source: string, code: ReactNode) => ReactNode
/** Set, a fence shows its source until the diagram is drawn, then this under the diagram. */
export const CommentMarkdownMermaidSourceContext = createContext<MermaidDrawnSourceRenderer | null>(
  null
)
/** Set, wraps each drawn diagram and the placeholder that holds its place. */
export const CommentMarkdownMermaidFrameContext = createContext<
  MermaidDiagramFrame | null | undefined
>(undefined)
