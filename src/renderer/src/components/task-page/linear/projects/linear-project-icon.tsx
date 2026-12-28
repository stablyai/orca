import React from 'react'

import { cn } from '@/lib/class-names'
import type { LinearProjectSummary } from '#shared/linear/project-types'
import { linearProjectGlyph } from './linear-project-icon-names'

export function LinearProjectIcon({
  project,
  className
}: {
  project: LinearProjectSummary
  className?: string
}): React.JSX.Element {
  const glyph = linearProjectGlyph(project.icon)
  return (
    <span
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground [container-type:size]',
        className
      )}
      style={project.color ? { color: project.color } : undefined}
      aria-hidden
    >
      {typeof glyph === 'string' ? (
        <span className="text-[85cqh] leading-none">{glyph}</span>
      ) : glyph ? (
        React.createElement(glyph, { className: 'size-full' })
      ) : (
        <span
          className="size-2.5 rounded-sm border border-border/50 bg-muted"
          style={project.color ? { backgroundColor: project.color } : undefined}
        />
      )}
    </span>
  )
}
