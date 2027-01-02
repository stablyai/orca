import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { PASTE_TERMINAL_TEXT_EVENT, type PasteTerminalTextDetail } from '@/constants/terminal'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import type { EphemeralSetupTab } from './use-ephemeral-setup-tab'

const AUTO_INSERT_DELAY_MS = 250
const READY_RETRY_MS = 100
// PTY startup may fail before exposing an ID; bound readiness polling to avoid hidden perpetual timers.
const READY_MAX_ATTEMPTS = 50
const PTY_TEXT_FALLBACK_MS = 750

function insertWhenPromptReady(
  sectionRef: RefObject<HTMLElement | null>,
  tabId: string,
  insert: () => void
): () => void {
  let canceled = false
  let insertionTimer: number | null = null
  let retryTimer: number | null = null
  let ptyFirstSeenAt: number | null = null

  const scheduleInsert = (): void => {
    if (insertionTimer !== null) {
      return
    }
    insertionTimer = window.setTimeout(() => {
      if (!canceled) {
        insert()
      }
    }, AUTO_INSERT_DELAY_MS)
  }

  const waitForTerminal = (attempt: number): void => {
    if (canceled) {
      return
    }
    const terminal = sectionRef.current?.querySelector<HTMLElement>('[data-terminal-tab-id]')
    if (terminal?.dataset.terminalTabId === tabId && terminal.querySelector('[data-pty-id]')) {
      // Wait for prompt text to avoid double-echoing pasted drafts before the login shell is ready.
      if (terminal.querySelector('.xterm-rows')?.textContent?.trim()) {
        scheduleInsert()
        return
      }
      if (ptyFirstSeenAt == null) {
        ptyFirstSeenAt = Date.now()
      }
      // GPU/canvas renderers may expose no DOM prompt text; settled PTY presence provides a bounded fallback.
      if (Date.now() - ptyFirstSeenAt >= PTY_TEXT_FALLBACK_MS) {
        scheduleInsert()
        return
      }
    } else {
      ptyFirstSeenAt = null
    }
    const nextAttempt = getNextTerminalReadyRetryAttempt(attempt)
    if (nextAttempt !== null) {
      retryTimer = window.setTimeout(() => waitForTerminal(nextAttempt), READY_RETRY_MS)
    }
  }

  waitForTerminal(0)
  return () => {
    canceled = true
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer)
    }
    if (insertionTimer !== null) {
      window.clearTimeout(insertionTimer)
    }
  }
}

function getNextTerminalReadyRetryAttempt(attempt: number): number | null {
  return attempt < READY_MAX_ATTEMPTS ? attempt + 1 : null
}

/** Pastes the command once per tab and command, as soon as the shell shows its prompt. */
export function useInsertCommandWhenReady({
  command,
  prepareCommandForShell,
  createdTab,
  cwd,
  terminalSectionRef,
  autoScrollIntoView
}: {
  command: string
  prepareCommandForShell:
    | ((command: string, shellOverride: string | undefined) => string)
    | undefined
  createdTab: EphemeralSetupTab | null
  cwd: string | null
  terminalSectionRef: RefObject<HTMLElement | null>
  autoScrollIntoView: boolean
}): void {
  const autoInsertedRef = useRef<{ tabId: string; command: string } | null>(null)
  const tabId = createdTab?.id ?? null

  const insertCommand = useCallback(() => {
    if (!createdTab) {
      return
    }
    const terminalCommand = prepareCommandForShell?.(command, createdTab.shellOverride) ?? command
    if (
      autoInsertedRef.current?.tabId === createdTab.id &&
      autoInsertedRef.current.command === terminalCommand
    ) {
      return
    }
    autoInsertedRef.current = { tabId: createdTab.id, command: terminalCommand }
    if (autoScrollIntoView) {
      terminalSectionRef.current?.scrollIntoView({
        behavior: 'auto',
        block: 'nearest'
      })
    }
    window.dispatchEvent(
      new CustomEvent<PasteTerminalTextDetail>(PASTE_TERMINAL_TEXT_EVENT, {
        detail: {
          tabId: createdTab.id,
          text: terminalCommand.trim()
        }
      })
    )
    focusTerminalTabSurface(createdTab.id)
  }, [autoScrollIntoView, command, createdTab, prepareCommandForShell, terminalSectionRef])

  useEffect(() => {
    if (!tabId || !cwd) {
      return
    }
    return insertWhenPromptReady(terminalSectionRef, tabId, insertCommand)
  }, [cwd, insertCommand, tabId, terminalSectionRef])
}
