import { useCallback, useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { computerIdOfHost, type QuiboComputerSession } from './quibo-computer-sessions'
import { sectionToTopLevelView } from './quibo-section-view'
import type { QuiboShellState } from './use-quibo-shell-state'

function activeWorkspaceComputerId(worktreeId: string): string {
  const store = useAppStore.getState()
  const hostId =
    store.activeWorkspaceExecutionHostId ?? findKnownWorktreeById(store, worktreeId)?.hostId
  return computerIdOfHost(hostId ?? LOCAL_EXECUTION_HOST_ID)
}

/** Names the computer only for a remote one: Orca keeps no host for this computer's workspaces. */
function showWorkspace(id: string, session: QuiboComputerSession | undefined): void {
  const hostId = session?.hostId === LOCAL_EXECUTION_HOST_ID ? undefined : session?.hostId
  appStoreActions.setActiveWorktree(id, hostId)
}

function runMarked(marker: { current: boolean }, change: () => void): void {
  marker.current = true
  try {
    change()
  } finally {
    marker.current = false
  }
}

/**
 * Keeps Orca's view and Quibo's section together, both ways: a section shows its Orca view, and a
 * terminal revealed from outside (`quibo terminal switch`, a notification) opens Agents on it.
 */
export function useQuiboWorkspaceView(
  {
    section,
    setSection,
    activeComputer,
    computers,
    selectComputer
  }: Pick<
    QuiboShellState,
    'section' | 'setSection' | 'activeComputer' | 'computers' | 'selectComputer'
  >,
  sessions: readonly QuiboComputerSession[],
  { agentsVisible, settingsOpen }: { agentsVisible: boolean; settingsOpen: boolean }
): (worktreeId: string) => void {
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  // Loading the saved settings replaces Orca's view, so the section shows its own again.
  const viewRestored = useAppStoreKey('persistedUIReady')
  /** This hook's own store writes, which must not read as a reveal. */
  const writingRef = useRef(false)
  const revealedRef = useRef<string | null>(null)
  const sectionRef = useRef(section)
  useEffect(() => {
    sectionRef.current = section
  }, [section])
  const write = useCallback((change: () => void) => runMarked(writingRef, change), [])

  useEffect(() => {
    let previous = useAppStore.getState()
    return subscribeAppStoreKeys(['activeView', 'activeWorktreeId', 'persistedUIReady'], () => {
      const next = useAppStore.getState()
      const revealed =
        next.activeView === 'terminal' &&
        next.activeWorktreeId !== null &&
        // Restoring the last session at start is no reveal.
        previous.persistedUIReady &&
        next.workspaceSessionReady &&
        (previous.activeView !== 'terminal' ||
          (sectionRef.current === 'agents' && previous.activeWorktreeId !== next.activeWorktreeId))
      previous = next
      if (revealed && !writingRef.current) {
        revealedRef.current = next.activeWorktreeId
        setSection('agents')
      }
    })
  }, [setSection])

  // Terminal needs clean hidden -> visible transitions, so Orca's view follows the section.
  useEffect(() => {
    // Orca's view stays on Settings while its window is open; closing runs this again.
    if (settingsOpen) {
      return
    }
    write(() =>
      appStoreActions.setActiveView(agentsVisible ? 'terminal' : sectionToTopLevelView(section))
    )
    if (!agentsVisible || sessions.some(({ id }) => id === activeWorktreeId)) {
      revealedRef.current = null
      return
    }
    if (activeWorktreeId !== null && revealedRef.current === activeWorktreeId) {
      const owner = activeWorkspaceComputerId(activeWorktreeId)
      if (
        !activeComputer.isAllMachines &&
        owner !== activeComputer.id &&
        computers.some(({ id }) => id === owner)
      ) {
        selectComputer(owner)
      }
      return
    }
    const first = sessions[0]
    if (first) {
      write(() => showWorkspace(first.id, first))
    }
  }, [
    agentsVisible,
    settingsOpen,
    viewRestored,
    section,
    sessions,
    activeWorktreeId,
    activeComputer,
    computers,
    selectComputer,
    write
  ])

  return useCallback(
    (worktreeId: string) => {
      const session = sessions.find(({ id }) => id === worktreeId)
      write(() => showWorkspace(worktreeId, session))
      setSection('agents')
    },
    [sessions, setSection, write]
  )
}
