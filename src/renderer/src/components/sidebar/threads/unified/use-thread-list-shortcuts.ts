import { useEffect, useLayoutEffect, useRef } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { appStoreActions } from '@/store/actions'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  registerWorktreeViewportKeyboardHandler,
  setVisibleWorktreeShortcutTargets
} from '../../worktree-list/listing/visible-worktrees'
import { focusProjects } from '../../worktree-list/navigation/focus-workspace-surface'
import { readWorktreeListShortcut } from '../../worktree-list/navigation/use-keyboard'
import type { SidebarThread } from '../thread-record'
import { currentThread, useUnifiedThreads } from './unified-threads-store'

const latestThread = (thread: SidebarThread) => currentThread(useUnifiedThreads.getState(), thread)

/** The workspace list's shortcuts, pointed at the thread rows on screen. */
export function useThreadListShortcuts(args: {
  scroller: HTMLElement | null
  /** Rows that open without starting anything; stepping must not reopen a closed thread. */
  threads: readonly SidebarThread[]
  selectedKey: string | undefined
  open: (thread: SidebarThread) => void
}): void {
  const latest = useRef(args)
  useLayoutEffect(() => {
    latest.current = args
  })
  const { threads } = args
  useLayoutEffect(() => {
    setVisibleWorktreeShortcutTargets(
      threads.map((thread) => ({
        id: thread.worktree.id,
        executionHostId: getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined),
        open: () => latest.current.open(latestThread(thread))
      }))
    )
  }, [threads])
  useLayoutEffect(() => () => setVisibleWorktreeShortcutTargets(null), [])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const shortcut = readWorktreeListShortcut(event)
      if (!shortcut) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const { scroller, threads, selectedKey, open } = latest.current
      if (shortcut === 'focus') {
        focusProjects(
          () =>
            scroller?.querySelector<HTMLElement>('[data-thread-target][aria-current]') ??
            scroller?.querySelector<HTMLElement>('[data-thread-target]') ??
            null
        )
        return
      }
      if (event.repeat || threads.length === 0) {
        return
      }
      const index = threads.findIndex((thread) => thread.paneKey === selectedKey)
      const step = shortcut === 'down' ? 1 : -1
      const next = index === -1 ? (step === 1 ? 0 : threads.length - 1) : index + step
      const thread = threads[(next + threads.length) % threads.length]
      open(latestThread(thread))
      appStoreActions.revealWorktreeInSidebar(thread.worktree.id, {
        executionHostId: getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
      })
    }
    const unregister = registerWorktreeViewportKeyboardHandler()
    addAppKeyListener('keydown', onKeyDown)
    return () => {
      unregister()
      removeAppKeyListener('keydown', onKeyDown)
    }
  }, [])
}
