import React, { useLayoutEffect } from 'react'
import { flushSync } from 'react-dom'
import { cn } from '@/lib/class-names'
import { FileExplorerHostBar } from './FileExplorerHostBar'
import { FileExplorerHostList } from './FileExplorerHostList'
import { FileExplorerToolbar } from '../panel/FileExplorerToolbar'
import { FileExplorerHostQueryRow } from './FileExplorerHostQueryRow'
import {
  HostModeContext,
  useFileExplorerHostModeContext
} from './file-explorer-host-mode-context-value'
import { useFileExplorerHostMode } from './use-file-explorer-host-mode'

/**
 * Owns Host-mode state below FileExplorerFiles so toggling re-renders only its subscribers;
 * `children` are elements from the parent render, so the tree bails out untouched.
 */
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
    // Why: flushed so the search field is uncovered before it is asked to take focus.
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
      canRefresh={props.canRefresh && !hostMode.active}
      canCollapseAll={props.canCollapseAll && !hostMode.active}
      // Why: the overlay hides the search; the toggle opens it, which leaves Host mode first.
      searchOpen={props.searchOpen && !hostMode.active}
      hostMode={{
        active: hostMode.active,
        available: hostMode.available,
        onToggle: hostMode.active ? hostMode.exit : hostMode.enter
      }}
    />
  )
}

/** Hides Project-only chrome in Host mode without unmounting it. */
export function FileExplorerProjectOnly({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const { active } = useFileExplorerHostModeContext()
  return <div className={cn(active ? 'hidden' : 'contents')}>{children}</div>
}

/**
 * Layers the Host overlay over the search pane and tree. Why: Host mode overlays instead of
 * unmounting so tree caches and listeners survive, and the covered Project UI is inert so it
 * cannot take focus or keystrokes (Tab, focus requests).
 */
export function FileExplorerHostCover({
  showDotfiles,
  children
}: {
  showDotfiles: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const { active } = useFileExplorerHostModeContext()
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <FileExplorerHostOverlay showDotfiles={showDotfiles} />
      <div
        className="flex min-h-0 flex-1 flex-col"
        inert={active}
        aria-hidden={active || undefined}
      >
        {children}
      </div>
    </div>
  )
}

/** Layered over the search field and tree so entering Host mode never shifts the surrounding layout. */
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
