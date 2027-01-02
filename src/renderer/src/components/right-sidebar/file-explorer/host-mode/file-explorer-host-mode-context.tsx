import React, { useLayoutEffect } from 'react'
import { flushSync } from 'react-dom'
import { cn } from '@/lib/class-names'
import { FileExplorerHostBar } from './FileExplorerHostBar'
import { FileExplorerHostList } from './FileExplorerHostList'
import { FileExplorerSearchPane } from '../combined-search/FileExplorerSearchPane'
import { FileExplorerScopeNotice } from '../panel/FileExplorerScopeNotice'
import { FileExplorerToolbar } from '../panel/FileExplorerToolbar'
import { FileExplorerHostQueryRow } from './FileExplorerHostQueryRow'
import {
  HostModeContext,
  useFileExplorerHostModeContext
} from './file-explorer-host-mode-context-value'
import { useFileExplorerHostMode } from './use-file-explorer-host-mode'

/** Holds Host-mode state below FileExplorerFiles, so toggling re-renders only its subscribers. */
export function FileExplorerHostModeProvider({
  activeWorktreeId,
  worktreePath,
  showDotfiles,
  exitHostModeRef,
  children
}: {
  activeWorktreeId: string | null
  worktreePath: string | null
  showDotfiles: boolean
  /** Lets the explorer's search opener leave Host mode first. */
  exitHostModeRef: React.RefObject<(() => void) | null>
  children: React.ReactNode
}): React.JSX.Element {
  const hostMode = useFileExplorerHostMode({ activeWorktreeId, worktreePath, showDotfiles })
  const { active, exit } = hostMode
  useLayoutEffect(() => {
    // Flushed so the search field is uncovered before it is asked to take focus.
    exitHostModeRef.current = active ? () => flushSync(exit) : null
  }, [active, exit, exitHostModeRef])
  return <HostModeContext.Provider value={hostMode}>{children}</HostModeContext.Provider>
}

export function FileExplorerHostAwareToolbar(
  props: Omit<React.ComponentProps<typeof FileExplorerToolbar>, 'hostMode'>
): React.JSX.Element {
  const hostMode = useFileExplorerHostModeContext()
  return (
    <FileExplorerToolbar
      {...props}
      canCollapseAll={props.canCollapseAll && !hostMode.active}
      searchOpen={props.searchOpen && !hostMode.active}
      hostMode={{
        active: hostMode.active,
        available: hostMode.available,
        onToggle: hostMode.active ? hostMode.exit : hostMode.enter
      }}
    />
  )
}

/** Hidden in Host mode without unmounting. */
export function FileExplorerHostAwareScopeNotice(
  props: React.ComponentProps<typeof FileExplorerScopeNotice>
): React.JSX.Element {
  const { active } = useFileExplorerHostModeContext()
  return (
    <div className={cn(active ? 'hidden' : 'contents')}>
      <FileExplorerScopeNotice {...props} />
    </div>
  )
}

/** Host mode covers the search pane instead of unmounting it, so the tree keeps its caches and scroll. */
export function FileExplorerHostAwareSearchPane(
  props: React.ComponentProps<typeof FileExplorerSearchPane>
): React.JSX.Element {
  const { active } = useFileExplorerHostModeContext()
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <FileExplorerHostOverlay showDotfiles={props.showDotfiles} />
      <div
        className="flex min-h-0 flex-1 flex-col"
        inert={active}
        aria-hidden={active || undefined}
      >
        <FileExplorerSearchPane {...props} />
      </div>
    </div>
  )
}

function FileExplorerHostOverlay({
  showDotfiles
}: {
  showDotfiles: boolean
}): React.JSX.Element | null {
  const hostMode = useFileExplorerHostModeContext()
  if (!hostMode.active) {
    return null
  }
  return (
    <div
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-sidebar"
      data-file-explorer-host-overlay=""
    >
      <div className="flex min-h-0 flex-1 flex-col animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none">
        <FileExplorerHostQueryRow />
        <FileExplorerHostBar hostMode={hostMode} />
        <FileExplorerHostList hostMode={hostMode} showDotfiles={showDotfiles} />
      </div>
    </div>
  )
}
