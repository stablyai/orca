import React, { useContext } from 'react'
import MermaidBlock from '@/components/editor/diagrams/MermaidBlock'
import { useMermaidDiagramExpand } from '@/components/editor/diagrams/use-mermaid-diagram-expand'
import { cn } from '@/lib/class-names'
import { CommentMarkdownMermaidFrameContext } from './comment-markdown-mermaid-policy'

export default function CommentMermaidBlock({
  content,
  className,
  pendingContent,
  renderEnabled = true,
  drawnSource
}: {
  content: string
  className?: string
  pendingContent?: React.ReactNode
  renderEnabled?: boolean
  drawnSource?: React.ReactNode
}): React.JSX.Element {
  const expand = useMermaidDiagramExpand()
  const frame = useContext(CommentMarkdownMermaidFrameContext)

  if (pendingContent === undefined) {
    return (
      <div className={cn(className)}>
        <MermaidBlock content={content} frame={frame} onExpand={expand} />
      </div>
    )
  }

  return (
    <MermaidBlock
      content={content}
      className={className}
      pendingContent={pendingContent}
      renderEnabled={renderEnabled}
      drawnSource={drawnSource}
      frame={frame}
      onExpand={expand}
    />
  )
}
