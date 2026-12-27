import React from 'react'
import MermaidBlock from '@/components/editor/diagrams/MermaidBlock'
import { useMermaidDiagramExpand } from '@/components/editor/diagrams/use-mermaid-diagram-expand'
import { cn } from '@/lib/class-names'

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

  if (pendingContent === undefined) {
    return (
      <div className={cn(className)}>
        <MermaidBlock content={content} onExpand={expand} />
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
      onExpand={expand}
    />
  )
}
