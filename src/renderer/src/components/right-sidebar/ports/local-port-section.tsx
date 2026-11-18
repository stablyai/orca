import React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { WorkspacePort } from '../../../../../shared/workspace/ports/workspace-ports'
import { LocalPortRow } from './local-port-row'

export type PortRowForwarding = {
  status: (port: WorkspacePort) => React.ReactNode
  menuItems: (port: WorkspacePort) => React.ReactNode
  /** Host row buttons after Open (Orca Cloud: Share…). */
  hostActions?: (port: WorkspacePort) => React.ReactNode
  copyAddress: (port: WorkspacePort) => string | undefined
}

export function LocalPortSection({
  id,
  title,
  ports,
  emptyText,
  collapsed,
  onToggle,
  onStopPort,
  onShowDetails,
  onOpenInBrowser,
  forwarding,
  onForwardPort,
  isPortForwarded
}: {
  id: string
  title: string
  ports: WorkspacePort[]
  emptyText?: React.ReactNode
  collapsed: boolean
  onToggle: () => void
  onStopPort: (port: WorkspacePort) => void
  onShowDetails: (port: WorkspacePort) => void
  onOpenInBrowser?: (port: WorkspacePort, event?: React.MouseEvent<HTMLButtonElement>) => void
  /** Per-row forwarding UI for a remote host's ports. */
  forwarding?: PortRowForwarding
  /** Absent when this client has no SSH forward route to the port's host. */
  onForwardPort?: (port: WorkspacePort) => void
  isPortForwarded?: (port: WorkspacePort) => boolean
}): React.JSX.Element | null {
  if (ports.length === 0 && !emptyText) {
    return null
  }

  return (
    <div className="px-3 pt-2">
      <button
        type="button"
        className="sticky top-0 z-10 mb-1 flex w-full items-center gap-1 border-b border-border/40 bg-background py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-controls={`local-port-section-${id}`}
      >
        <ChevronRight
          size={12}
          className={cn('shrink-0 transition-transform', !collapsed && 'rotate-90')}
        />
        <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </span>
        {ports.length > 0 && (
          <span className="ml-1 text-2xs text-muted-foreground">{ports.length}</span>
        )}
      </button>
      {!collapsed && (
        <div id={`local-port-section-${id}`}>
          {ports.length > 0
            ? ports.map((port) => (
                <LocalPortRow
                  key={port.id}
                  port={port}
                  onStop={onStopPort}
                  onShowDetails={onShowDetails}
                  onOpenInBrowser={onOpenInBrowser}
                  forwardStatus={forwarding?.status(port)}
                  forwardMenuItems={forwarding?.menuItems(port)}
                  shareAction={forwarding?.hostActions?.(port)}
                  copyAddress={forwarding?.copyAddress(port)}
                  onForward={isPortForwarded?.(port) ? undefined : onForwardPort}
                />
              ))
            : emptyText && <div className="py-1 text-xs text-muted-foreground">{emptyText}</div>}
        </div>
      )}
    </div>
  )
}
