import type { ReactNode } from 'react'

export function BotSidebarEntryWrap({
  parentId,
  depth,
  children
}: {
  parentId?: string
  depth: number
  children: ReactNode
}) {
  return parentId === undefined ? (
    children
  ) : (
    <div
      data-bot-parent-folder={parentId}
      data-bot-folder-depth={depth}
      style={{ paddingInlineStart: `min(${depth * 0.75}rem, 33%)` }}
    >
      {children}
    </div>
  )
}
