import React from 'react'
import { Laptop, Server } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { ProjectHostGroupMeta } from '../listing/project-host-groups'

/** Wraps a workspace row slice in a rounded host container with a top-left host label header. */
export function ProjectHostGroupRowFrame({
  meta,
  boxLeft,
  before,
  closing,
  after,
  hasLineageGuides = false,
  children
}: {
  meta: ProjectHostGroupMeta
  boxLeft: number
  before: number
  closing: number
  after: number
  hasLineageGuides?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="relative"
      style={{
        paddingTop: meta.isFirst ? Math.max(4, before) : 0,
        paddingBottom: meta.isLast ? Math.max(8, after) : 0
      }}
    >
      <div
        data-project-host-box=""
        data-project-host-kind={meta.isLocal ? 'local' : 'remote'}
        data-project-host-first={meta.isFirst ? '' : undefined}
        data-project-host-last={meta.isLast ? '' : undefined}
        className={cn(
          'relative border-x border-worktree-sidebar-divider/70 bg-worktree-sidebar-accent/25 pr-1',
          meta.isFirst && 'rounded-t-xl border-t pt-1',
          meta.isLast && 'rounded-b-xl border-b'
        )}
        style={{ marginLeft: boxLeft, marginRight: 6 }}
      >
        {meta.isFirst ? (
          <div
            data-project-host-box-header=""
            title={meta.hostLabel}
            className="flex items-center gap-1.5 px-2.5 pt-0.5 pb-1 text-[11px] leading-none font-medium text-muted-foreground/85 select-none"
          >
            {meta.isLocal ? (
              <Laptop className="size-3 shrink-0 opacity-70" aria-hidden="true" />
            ) : (
              <Server className="size-3 shrink-0 opacity-70" aria-hidden="true" />
            )}
            <span className="truncate">{meta.hostLabel}</span>
          </div>
        ) : null}
        <div
          className="relative"
          data-worktree-lineage-row={hasLineageGuides ? '' : undefined}
          style={{
            paddingTop: meta.isFirst ? 0 : before,
            paddingBottom: meta.isLast ? Math.max(4, closing) : Math.max(2, closing)
          }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
