import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { listenForAppShortcuts } from '@/hooks/app-commands/keyboard-double-tap-reader'
import type { KeybindingInput } from '#shared/keybindings/types'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  registerWorktreeViewportKeyboardHandler,
  setVisibleWorktreeShortcutTargets
} from '../../worktree-list/listing/visible-worktrees'
import { readBotsKeyboardCycleEntries } from '../../worktree-list/navigation/bots-keyboard-cycle-entries'
import { focusProjects } from '../../worktree-list/navigation/focus-workspace-surface'
import {
  readSidebarCycleOrigin,
  selectSidebarProjectsShown
} from '../../worktree-list/navigation/sidebar-keyboard-cycle-state'
import { readWorktreeListShortcut } from '../../worktree-list/navigation/use-keyboard'
import type { SidebarThread } from '../thread-record'
import { handleThreadDoneShortcut } from './use-thread-done-shortcut'
import type { ThreadListRow } from './unified-thread-rows'
import {
  currentThread,
  useUnifiedThreads,
  type UnifiedThreadActions
} from './unified-threads-store'

const latestThread = (thread: SidebarThread) => currentThread(useUnifiedThreads.getState(), thread)

type ShortcutArgs = {
  scroller: HTMLElement | null
  /** Rows that open without starting anything; stepping must not reopen a closed thread. */
  threads: readonly SidebarThread[]
  selectedKey: string | undefined
  open: (thread: SidebarThread) => void
  archive: UnifiedThreadActions['archive']
}

/** `open` is false when the row can't open yet, so the step moves on to the next one. */
type Stop = { current: boolean; open: () => boolean }

/** The threads and Bots rows on screen, in the order the sidebar shows its sections. */
function readStops({ threads, selectedKey, open }: ShortcutArgs): Stop[] {
  const state = useAppStore.getState()
  const from = readSidebarCycleOrigin(state)
  const threadStops = selectSidebarProjectsShown(state)
    ? threads.map((thread) => ({
        current: thread.paneKey === selectedKey,
        open: () => {
          const latest = latestThread(thread)
          open(latest)
          appStoreActions.revealWorktreeInSidebar(latest.worktree.id, {
            executionHostId: getWorktreeExecutionHostId(latest.worktree, latest.repo ?? undefined)
          })
          return true
        }
      }))
    : []
  const botStops = readBotsKeyboardCycleEntries().map((entry) => ({
    current:
      entry.worktreeId === from.worktreeId &&
      (from.executionHostId === null || entry.executionHostId === from.executionHostId),
    open: () => {
      const opened = entry.open()
      if (opened) {
        requestScrollToCurrentWorkspaceReveal({
          highlight: false,
          keyboardBotEntryKey: entry.entryKey
        })
      }
      return opened
    }
  }))
  return state.sidebarProjectsFirst ? [...threadStops, ...botStops] : [...botStops, ...threadStops]
}

/** The workspace list's shortcuts, pointed at the thread rows on screen. */
export function useThreadListShortcuts(args: ShortcutArgs): void {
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
    const onKeyDown = (event: KeyboardEvent, input: KeybindingInput): void => {
      if (event.target instanceof Element && event.target.matches(TARGET)) {
        handleThreadDoneShortcut(event, input, latest.current.archive)
      }
      const shortcut = readWorktreeListShortcut(event, input)
      if (!shortcut) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (shortcut === 'focus') {
        const { scroller } = latest.current
        focusProjects(
          () =>
            scroller?.querySelector<HTMLElement>('[data-thread-target][aria-current]') ??
            scroller?.querySelector<HTMLElement>('[data-thread-target]') ??
            null
        )
        return
      }
      if (event.repeat) {
        return
      }
      const stops = readStops(latest.current)
      const step = shortcut === 'down' ? 1 : -1
      const current = stops.findIndex((stop) => stop.current)
      const next = current === -1 ? (step === 1 ? 0 : stops.length - 1) : current + step
      for (let tries = 0; tries < stops.length; tries += 1) {
        if (stops.at((next + tries * step) % stops.length)?.open()) {
          return
        }
      }
    }
    const unregister = registerWorktreeViewportKeyboardHandler()
    const stopListening = listenForAppShortcuts(onKeyDown)
    return () => {
      unregister()
      stopListening()
    }
  }, [])
}

const TARGET = '[data-thread-target]'
const SECTIONS = [
  '[data-thread-list-snoozed]',
  '[data-thread-list-done]',
  '[data-unified-thread-list]'
]

/** The row that is leaving, and where focus goes then: the rows after it, then the ones before it. */
type Move = { row: Element; targets: readonly HTMLElement[] }

function planMove(paneKey: string): Move | null {
  // A focus ring means a key press, in the row or its menu; a click has no place to keep.
  const row = document.activeElement?.matches(':focus-visible')
    ? document.querySelector(`[data-thread-list-row="${CSS.escape(paneKey)}"]`)
    : null
  if (!row) {
    return null
  }
  const targets = [...(row.closest(SECTIONS.join())?.querySelectorAll<HTMLElement>(TARGET) ?? [])]
  const at = targets.findIndex((target) => row.contains(target))
  return { row, targets: [...targets.slice(at + 1), ...targets.slice(0, at).toReversed()] }
}

/** Keeps keyboard focus in the list when marking a thread done or not done, or snoozing or waking it, takes its row away. */
export function useThreadFocus(
  rows: readonly ThreadListRow[],
  actions: UnifiedThreadActions
): UnifiedThreadActions {
  const move = useRef<Move | null>(null)
  useEffect(() => {
    const left = move.current
    if (!left || left.row.isConnected) {
      return
    }
    move.current = null
    if (document.activeElement === document.body) {
      const target =
        left.targets.find((element) => element.isConnected) ??
        SECTIONS.map((section) => document.querySelector<HTMLElement>(`${section} ${TARGET}`)).find(
          Boolean
        )
      target?.focus()
    }
  }, [rows])
  return useMemo(
    () => ({
      ...actions,
      archive: (paneKey, options) => {
        move.current = planMove(paneKey)
        actions.archive(paneKey, options)
      },
      restore: (paneKey) => {
        move.current = planMove(paneKey)
        actions.restore(paneKey)
      },
      snooze: (thread, until) => {
        const { paneKey } = thread
        move.current = planMove(paneKey)
        return actions.snooze(thread, until)
      },
      wake: (paneKey) => {
        move.current = planMove(paneKey)
        actions.wake(paneKey)
      }
    }),
    [actions]
  )
}
