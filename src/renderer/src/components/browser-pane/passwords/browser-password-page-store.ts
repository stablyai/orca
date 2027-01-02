import { useSyncExternalStore } from 'react'
import type {
  BrowserPasswordFieldFocusEvent,
  BrowserPasswordSavePrompt
} from '#shared/browser/passwords/browser-passwords-types'

type PageState = {
  savePrompt: BrowserPasswordSavePrompt | null
  /** `performance.now()` when an already-open save prompt was refreshed by a vault change. */
  savePromptRefreshedAt: number
  focusedField: BrowserPasswordFieldFocusEvent | null
  /** `performance.now()` when the focused field's list was first offered. */
  focusedFieldShownAt: number
}

const EMPTY_PAGE_STATE: PageState = {
  savePrompt: null,
  savePromptRefreshedAt: 0,
  focusedField: null,
  focusedFieldShownAt: 0
}

const pages = new Map<string, PageState>()
const listeners = new Set<() => void>()
let installed = false

function update(browserPageId: string, patch: Partial<PageState>): void {
  const next = { ...(pages.get(browserPageId) ?? EMPTY_PAGE_STATE), ...patch }
  if (!next.savePrompt && !next.focusedField) {
    pages.delete(browserPageId)
  } else {
    pages.set(browserPageId, next)
  }
  for (const listener of listeners) {
    listener()
  }
}

// Why one app-wide subscription: a save offer must not be lost while its pane is between mounts.
function install(): void {
  if (installed || !window.api?.browserPasswords) {
    return
  }
  installed = true
  const api = window.api.browserPasswords
  api.onSavePrompt((prompt) => {
    const refreshed = pages.get(prompt.browserPageId)?.savePrompt?.promptId === prompt.promptId
    update(prompt.browserPageId, {
      savePrompt: prompt,
      savePromptRefreshedAt: refreshed ? performance.now() : 0
    })
  })
  api.onSavePromptClosed(({ promptId }) => {
    for (const [browserPageId, state] of pages) {
      if (state.savePrompt?.promptId === promptId) {
        update(browserPageId, { savePrompt: null, savePromptRefreshedAt: 0 })
      }
    }
  })
  api.onFieldFocus((event) => {
    const current = pages.get(event.browserPageId)
    update(event.browserPageId, {
      focusedField: event,
      focusedFieldShownAt:
        current?.focusedField?.fieldToken === event.fieldToken
          ? current.focusedFieldShownAt
          : performance.now()
    })
  })
  api.onFieldBlur((event) => {
    if (pages.get(event.browserPageId)?.focusedField?.fieldToken === event.fieldToken) {
      update(event.browserPageId, { focusedField: null })
    }
  })
}

function subscribe(listener: () => void): () => void {
  install()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBrowserPasswordPageState(browserPageId: string): PageState {
  return useSyncExternalStore(subscribe, () => pages.get(browserPageId) ?? EMPTY_PAGE_STATE)
}

export function clearBrowserPasswordFocusedField(browserPageId: string): void {
  update(browserPageId, { focusedField: null })
}

export function clearBrowserPasswordSavePrompt(browserPageId: string, promptId?: string): void {
  if (promptId && pages.get(browserPageId)?.savePrompt?.promptId !== promptId) {
    return
  }
  update(browserPageId, { savePrompt: null, savePromptRefreshedAt: 0 })
}

// Chrome ignores clicks on its fill popup for this long after it appears, against clickjacking.
const FILL_CLICK_GUARD_MS = 500

export function isBrowserPasswordFillClickAllowed(shownAt: number): boolean {
  return performance.now() - shownAt >= FILL_CLICK_GUARD_MS
}
