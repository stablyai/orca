import React, { useMemo } from 'react'
import { Plug } from 'lucide-react'
import { useAppStore } from '@/store'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  getTerminalLaunchedPorts,
  resolvePortTerminalTarget,
  type TerminalLaunchedPort
} from '@/lib/workspace-ports/workspace-port-terminal-rows'
import type { WorkspacePort } from '../../../../../../shared/workspace/ports/workspace-ports'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

type WorktreeCardPortRowsProps = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  ports: readonly WorkspacePort[]
}

function openPortTerminal(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  port: TerminalLaunchedPort
): void {
  const target = resolvePortTerminalTarget(
    useAppStore.getState(),
    worktreeId,
    port.advertisedPtyId,
    executionHostId ?? null
  )
  if (target && revealTerminalPane(target)) {
    return
  }
  // The printing terminal is not in a known tab (e.g. still restoring); open the workspace instead.
  activateAndRevealWorkspace(worktreeId, executionHostId ? { executionHostId } : undefined)
}

/** The PTY in the focused terminal pane of this workspace, so the row of the server running there reads as current. */
function useFocusedTerminalPtyId(worktreeId: string): string | null {
  return useAppStore((s) => {
    const tabId = s.activeTabId
    if (s.activeWorktreeId !== worktreeId || s.activeTabType !== 'terminal' || !tabId) {
      return null
    }
    if (!(s.tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)) {
      return null
    }
    const layout = s.terminalLayoutsByTabId[tabId]
    const leafId = layout?.activeLeafId
    return leafId ? (layout?.ptyIdsByLeafId?.[leafId] ?? null) : null
  })
}

/** One row per server a workspace terminal started, under the agent rows; a click opens that terminal. */
export function WorktreeCardPortRows({
  worktreeId,
  executionHostId,
  ports
}: WorktreeCardPortRowsProps): React.JSX.Element | null {
  const t = useTranslate()
  const launched = useMemo(() => getTerminalLaunchedPorts(ports), [ports])
  const focusedPtyId = useFocusedTerminalPtyId(worktreeId)
  if (launched.length === 0) {
    return null
  }
  return (
    <div className="flex min-w-0 flex-col">
      {launched.map((port) => (
        <button
          key={port.port}
          type="button"
          draggable={false}
          className={cn(
            'group/port-row flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-sm px-1 text-left text-[11px] leading-none',
            'text-muted-foreground worktree-agent-row-hover',
            'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'
          )}
          // Same focused-pane fill as an agent row whose terminal is the active pane.
          data-focused-agent-pane={port.advertisedPtyId === focusedPtyId ? 'true' : undefined}
          aria-current={port.advertisedPtyId === focusedPtyId ? 'true' : undefined}
          title={port.advertisedUrl}
          aria-label={t(
            'auto.components.sidebar.WorktreeCardPortRows.openTerminal',
            'Open the terminal running port {{port}}',
            { port: port.port }
          )}
          onClick={(event) => {
            event.stopPropagation()
            openPortTerminal(worktreeId, executionHostId, port)
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onDragStart={(event) => event.stopPropagation()}
        >
          <Plug className="size-3 shrink-0 text-muted-foreground/70" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-normal tabular-nums text-muted-foreground/90">{port.port}</span>
            {port.processName ? (
              <span className="text-muted-foreground/65"> - {port.processName}</span>
            ) : null}
          </span>
        </button>
      ))}
    </div>
  )
}
