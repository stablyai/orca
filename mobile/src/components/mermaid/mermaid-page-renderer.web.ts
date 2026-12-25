import { createMermaidRendererStore } from '../../../../src/shared/document-preview/mermaid-diagram'

// Full pele is one module (the shell caps the page's asset count); it and the sanitizer load with the
// page's first diagram, so pages without diagrams evaluate neither; KaTeX only for math labels.
export const pageMermaidRenderer = createMermaidRendererStore(
  async () => {
    const [pele, { default: purify }] = await Promise.all([import('pele'), import('dompurify')])
    return { pele, purify }
  },
  async () => (await import('katex')).default
)
