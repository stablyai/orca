import type { MermaidRendererStore } from '../../../../src/shared/document-preview/mermaid-diagram'

// Native renders have no document to draw SVG into; keep pele and KaTeX out of native bundles.
export const pageMermaidRenderer: MermaidRendererStore = {
  subscribe: () => () => {},
  read: () => null,
  load: () => Promise.reject(new Error('Diagrams need a document'))
}
