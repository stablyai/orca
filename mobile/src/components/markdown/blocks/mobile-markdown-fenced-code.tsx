import type { Code } from 'mdast'
import type { ReactNode } from 'react'
import type { MarkdownBlockContext } from './mobile-markdown-blocks'
import { isMobileMermaidLanguage } from './mobile-mermaid-language'
import { renderMobileMarkdownCarouselCode } from './MobileMarkdownImageCarousel'
import { codeFenceClosed } from './mobile-markdown-code-nodes'
import { MermaidDiagram } from '../../mermaid/MermaidDiagram'
import { MobileMarkdownCodeBlock } from './MobileMarkdownCodeBlock'

/** Prose base size — passed to MermaidDiagram fallback mono text. */
const MERMAID_BASE = 13

export function renderCode(node: Code, key: number, ctx: MarkdownBlockContext): ReactNode {
  // Keep streaming/unclosed Mermaid fences as code; per-tick WebView mounts would reload document up to 20x/sec. Render diagram only once complete.
  const closed = codeFenceClosed(node)
  if (!ctx.growing && closed && isMobileMermaidLanguage(node.lang ?? undefined)) {
    const occurrence = ctx.mermaidOccurrences.get(node.value) ?? 0
    ctx.mermaidOccurrences.set(node.value, occurrence + 1)
    return (
      <MermaidDiagram key={`${node.value}:${occurrence}`} source={node.value} base={MERMAID_BASE} />
    )
  }
  return (
    (!ctx.growing && closed
      ? renderMobileMarkdownCarouselCode(node.lang, node.value, key, ctx.renderImage)
      : null) ?? (
      <MobileMarkdownCodeBlock
        key={key}
        code={node.value}
        language={node.lang ?? undefined}
        codeText={ctx.styles.codeText}
        textScale={ctx.textScale}
        sourceLine={node.position?.start.line}
        streaming={ctx.growing && !closed}
      />
    )
  )
}
