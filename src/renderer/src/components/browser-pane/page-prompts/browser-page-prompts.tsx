import { useEffect } from 'react'
import type {
  BrowserLocalPagePrompt,
  BrowserPagePromptAnswer,
  BrowserPagePromptDetails,
  BrowserPagePromptKind,
  BrowserPagePromptRequest
} from '../../../../../shared/browser/prompts/browser-page-prompt'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { resolveBrowserWorkspaceOwner } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import { useAppStore } from '@/store/index'
import { browserGuestActivity, onBrowserGuestActivity } from '../host-guest/browser-guest-activity'
import {
  clearHeldBrowserPagePrompts,
  moveHeldBrowserPagePromptWorktree,
  recordHeldBrowserPagePrompt,
  releaseHeldBrowserPagePrompt
} from './browser-page-prompt-held-state'

/** How the window asks one kind of page prompt. */
export type BrowserPagePromptHandler<K extends BrowserPagePromptKind> = {
  /** Resolves the user's answer; null when they decline or dismiss it, or `signal` aborts. */
  ask: (
    confirm: ConfirmationDialogContextValue,
    details: BrowserPagePromptDetails<K>,
    signal: AbortSignal
  ) => Promise<BrowserPagePromptAnswer<K> | null>
  /** The user said yes but Orca could not carry it out. */
  onFailed?: (details: BrowserPagePromptDetails<K>) => void
}

type BrowserPagePromptHandlers = {
  [K in BrowserPagePromptKind]: BrowserPagePromptHandler<K>
}

type ShowingPrompt = {
  abort: AbortController
  reason: 'closed' | 'hidden' | null
}

type PendingLocalPrompt = {
  request: BrowserLocalPagePrompt
  closed: boolean
  held: boolean
  heldWorktreeId: string | null
  showing: ShowingPrompt | null
}

let promptHandlersPromise: Promise<BrowserPagePromptHandlers> | null = null
let loadedPromptHandlers: BrowserPagePromptHandlers | null = null

function loadBrowserPagePromptHandlers(): Promise<BrowserPagePromptHandlers> {
  if (!promptHandlersPromise) {
    promptHandlersPromise = import('./browser-page-prompt-handlers')
      .then((module) => {
        loadedPromptHandlers = module.BROWSER_PAGE_PROMPT_HANDLERS
        return module.BROWSER_PAGE_PROMPT_HANDLERS
      })
      .catch((error: unknown) => {
        promptHandlersPromise = null
        throw error
      })
  }
  return promptHandlersPromise
}

/** Asks a page prompt the way this window does; streamed server pages ask through it too. */
export async function askBrowserPagePrompt<K extends BrowserPagePromptKind>(
  confirm: ConfirmationDialogContextValue,
  request: BrowserPagePromptRequest<K>,
  signal: AbortSignal
): Promise<BrowserPagePromptAnswer<K> | null> {
  const handlers = await loadBrowserPagePromptHandlers()
  if (signal.aborted) {
    return null
  }
  const handler: BrowserPagePromptHandler<K> = handlers[request.kind]
  return handler.ask(confirm, request.details, signal)
}

export function reportBrowserPagePromptFailed<K extends BrowserPagePromptKind>(
  request: BrowserPagePromptRequest<K>
): void {
  void loadBrowserPagePromptHandlers()
    .then((handlers) => {
      const handler: BrowserPagePromptHandler<K> = handlers[request.kind]
      handler.onFailed?.(request.details)
    })
    .catch(() => {})
}

function askWithHandlers(
  confirm: ConfirmationDialogContextValue,
  handlers: BrowserPagePromptHandlers,
  request: BrowserPagePromptRequest,
  signal: AbortSignal
): Promise<unknown> {
  switch (request.kind) {
    case 'external-app':
      return handlers['external-app'].ask(confirm, request.details, signal)
    case 'http-auth':
      return handlers['http-auth'].ask(confirm, request.details, signal)
    case 'javascript-dialog':
      return handlers['javascript-dialog'].ask(confirm, request.details, signal)
    case 'site-permission':
      return handlers['site-permission'].ask(confirm, request.details, signal)
  }
}

/** True when the page is on screen and, in a split layout, its split group owns focus. */
export function canShowBrowserPagePrompt(browserPageId: string | undefined): boolean {
  if (!browserPageId) {
    return true
  }
  if (browserGuestActivity.get(browserPageId)?.visible !== true) {
    return false
  }
  const state = useAppStore.getState()
  const owner = resolveBrowserWorkspaceOwner(state, browserPageId)
  if (!owner) {
    return true
  }
  const groups = state.groupsByWorktree[owner.worktreeId]
  if (!groups || groups.length <= 1) {
    return true
  }
  const focusedGroupId = state.activeGroupIdByWorktree[owner.worktreeId]
  if (!focusedGroupId || !groups.some((group) => group.id === focusedGroupId)) {
    return true
  }
  const unifiedTab = state.unifiedTabsByWorktree[owner.worktreeId]?.find(
    (tab) => tab.contentType === 'browser' && tab.entityId === owner.workspaceId
  )
  return !unifiedTab || unifiedTab.groupId === focusedGroupId
}

function setPromptHeld(entry: PendingLocalPrompt, held: boolean): void {
  if (!entry.request.browserPageId) {
    entry.held = held
    return
  }
  if (entry.held === held) {
    if (held) {
      const worktreeId =
        resolveBrowserWorkspaceOwner(useAppStore.getState(), entry.request.browserPageId)
          ?.worktreeId ?? null
      if (worktreeId !== entry.heldWorktreeId) {
        moveHeldBrowserPagePromptWorktree(entry.heldWorktreeId, worktreeId)
        entry.heldWorktreeId = worktreeId
      }
    }
    return
  }
  entry.held = held
  if (held) {
    const worktreeId =
      resolveBrowserWorkspaceOwner(useAppStore.getState(), entry.request.browserPageId)
        ?.worktreeId ?? null
    entry.heldWorktreeId = worktreeId
    recordHeldBrowserPagePrompt(entry.request.browserPageId, worktreeId)
  } else {
    const worktreeId = entry.heldWorktreeId
    entry.heldWorktreeId = null
    releaseHeldBrowserPagePrompt(entry.request.browserPageId, worktreeId)
  }
}

function subscribeBrowserPagePrompts(confirm: ConfirmationDialogContextValue): () => void {
  if (typeof window.api.browser?.onPagePromptRequest !== 'function') {
    return () => {}
  }
  let disposed = false
  const pending = new Map<string, PendingLocalPrompt>()
  let stopWatchers: (() => void) | null = null

  const syncWatchers = (): void => {
    if (pending.size > 0 && !stopWatchers) {
      const stopActivity = onBrowserGuestActivity((pageId) => reconcile(pageId))
      const stopStore = useAppStore.subscribe((state, prev) => {
        if (
          state.activeGroupIdByWorktree !== prev.activeGroupIdByWorktree ||
          state.groupsByWorktree !== prev.groupsByWorktree ||
          state.unifiedTabsByWorktree !== prev.unifiedTabsByWorktree ||
          state.browserTabsByWorktree !== prev.browserTabsByWorktree
        ) {
          reconcile()
        }
      })
      stopWatchers = () => {
        stopActivity()
        stopStore()
      }
    } else if (pending.size === 0 && stopWatchers) {
      stopWatchers()
      stopWatchers = null
    }
  }

  const showEntry = (entry: PendingLocalPrompt, handlers: BrowserPagePromptHandlers): void => {
    const showing: ShowingPrompt = { abort: new AbortController(), reason: null }
    entry.showing = showing
    setPromptHeld(entry, false)
    void askWithHandlers(confirm, handlers, entry.request, showing.abort.signal)
      .then(async (answer) => {
        if (showing.reason !== null || entry.closed) {
          return
        }
        entry.closed = true
        entry.showing = null
        pending.delete(entry.request.requestId)
        syncWatchers()
        const result = await window.api.browser.respondPagePrompt({
          requestId: entry.request.requestId,
          answer
        })
        if (result === 'failed') {
          reportBrowserPagePromptFailed(entry.request)
        }
      })
      .catch(() => {})
  }

  const reconcile = (changedPageId?: string): void => {
    if (disposed) {
      return
    }
    for (const entry of pending.values()) {
      if (
        entry.closed ||
        (changedPageId !== undefined && entry.request.browserPageId !== changedPageId)
      ) {
        continue
      }
      const ready = canShowBrowserPagePrompt(entry.request.browserPageId)
      if (entry.showing) {
        if (!ready) {
          // Why: leaving the tab or split hides the modal without declining on the user's behalf.
          const showing = entry.showing
          showing.reason = 'hidden'
          entry.showing = null
          setPromptHeld(entry, true)
          showing.abort.abort()
        }
        continue
      }
      if (!ready) {
        setPromptHeld(entry, true)
        continue
      }
      if (loadedPromptHandlers) {
        showEntry(entry, loadedPromptHandlers)
      }
    }
  }

  const unsubscribeClosed = window.api.browser.onPagePromptClosed(({ requestId }) => {
    const entry = pending.get(requestId)
    if (!entry) {
      return
    }
    entry.closed = true
    pending.delete(requestId)
    setPromptHeld(entry, false)
    if (entry.showing) {
      entry.showing.reason = 'closed'
      entry.showing.abort.abort()
      entry.showing = null
    }
    syncWatchers()
  })

  const unsubscribeRequests = window.api.browser.onPagePromptRequest((request) => {
    if (pending.has(request.requestId)) {
      return
    }
    const entry: PendingLocalPrompt = {
      request,
      closed: false,
      held: false,
      heldWorktreeId: null,
      showing: null
    }
    pending.set(request.requestId, entry)
    syncWatchers()
    reconcile()
    if (!loadedPromptHandlers) {
      void loadBrowserPagePromptHandlers().then(
        () => reconcile(),
        () => {}
      )
    }
  })

  return () => {
    disposed = true
    unsubscribeRequests()
    unsubscribeClosed()
    for (const entry of pending.values()) {
      entry.closed = true
      if (entry.showing) {
        entry.showing.reason = 'closed'
        entry.showing.abort.abort()
        entry.showing = null
      }
    }
    pending.clear()
    syncWatchers()
    clearHeldBrowserPagePrompts()
  }
}

export function BrowserPagePrompts(): null {
  const confirm = useConfirmationDialog()
  useEffect(() => subscribeBrowserPagePrompts(confirm), [confirm])
  return null
}
