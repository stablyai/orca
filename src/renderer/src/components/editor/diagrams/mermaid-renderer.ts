import DOMPurify from 'dompurify'
import { createMermaidRendererStore } from '../../../../../shared/document-preview/mermaid-diagram'

// Labels are measured in system faces, so nothing waits on web fonts (document.fonts.ready can sit
// pending for as long as any face in the window is loading).
export const mermaidRenderer = createMermaidRendererStore(
  async () => ({ pele: await import('pele/lazy'), purify: DOMPurify }),
  async () => (await import('katex')).default
)
