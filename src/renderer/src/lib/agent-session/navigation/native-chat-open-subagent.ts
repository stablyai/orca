// Which subagent each chat pane shows in its sheet; session-only, never persisted.

import { useCallback, useSyncExternalStore } from 'react'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { createListenerSet } from '#shared/collections/listener-set'

/** Marks the pane's subagent sheet, the one dialog whose Esc goes back a level. */
export const NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE = 'data-native-chat-subagent-sheet'
/** The sheet's Close, which takes focus a vanished Stop dropped. */
export const NATIVE_CHAT_SUBAGENT_SHEET_CLOSE_ATTRIBUTE = 'data-native-chat-subagent-sheet-close'

/** The subagent a transcript shows (null: the conversation) and how its pane switches. */
export type NativeChatSubagentView = {
  agentId: string | null
  open: (agentId: string | null) => void
  /** The reader opened it in the chat they were looking at, rather than came back to it. */
  opened?: boolean
  /** The open view names the subagent that spawned it, which the header and Esc return to. */
  noteParent?: (parentId: string | null) => void
  /** Its rows are not read yet, so how it ended is not known. */
  unread?: true
  /** Its last read failed; reads its rows again at once. */
  retryRead?: () => void
  /** What it was asked, where its own rows say it rather than the call that started it. */
  prompt?: string
  /** Present on the sheet's view: what its header offers beyond the switcher. */
  sheet?: NativeChatSubagentSheetControls
}

/** How a chat pane's subagent detail view is presented: modal sheet or docked beside the chat. */
export type SubagentDetailPresentationMode = 'sheet' | 'beside'

export type NativeChatSubagentSheetControls = {
  titleId: string
  /** The workflow run it belongs to; pressing it goes back to the chat. */
  run?: string
  /** The subagent's Stop, which shows while it can be stopped. */
  stop?: React.ReactNode
  /** Which agent waits on the person: undefined none, null the main agent. */
  waiting?: string | null
  /** Closes the sheet, or swaps it, to where the waiting prompt shows. */
  showWaiting: (agentId: string | null) => void
  /** Active presentation of the detail surface (`sheet` or `beside`). */
  presentation?: SubagentDetailPresentationMode
  /** Whether the chat pane is currently wide enough to display the detail view beside chat. */
  canShowBeside?: boolean
  /** Switches this chat pane between sheet and beside presentation. */
  onTogglePresentation?: () => void
}

/** The open subagent and, once its view has read its spawn chain, its parent (null: the main agent). */
type NativeChatOpenSubagent = { agentId: string; parentId: string | null }

const openByPane = new Map<string, NativeChatOpenSubagent>()
// Per-pane session override (`sheet` or `beside`); absent follows the user's wide-screen default.
const presentationOverrideByPane = new Map<string, SubagentDetailPresentationMode>()
// What had focus when the sheet opened, to hand it back on close; 'prompt': the pane's waiting prompt. Held weakly:
// the opener lives in a chat view that can be released while the sheet stays open, and must not keep its DOM.
const openerByPane = new Map<string, WeakRef<Element> | 'prompt'>()
// The subagent a Show swapped the sheet to; its waiting prompt takes focus as it moves into the sheet.
const promptFocusByPane = new Map<string, string>()
const listeners = createListenerSet()

export function readNativeChatOpenSubagent(paneKey: string): NativeChatOpenSubagent | null {
  return openByPane.get(paneKey) ?? null
}

export function readNativeChatSubagentPresentationOverride(
  paneKey: string
): SubagentDetailPresentationMode | null {
  return presentationOverrideByPane.get(paneKey) ?? null
}

/** Override this chat pane's subagent presentation for the current session without changing selection. */
export function setNativeChatSubagentPresentation(
  paneKey: string,
  mode: SubagentDetailPresentationMode | null
): void {
  const current = presentationOverrideByPane.get(paneKey) ?? null
  if (current === mode) {
    return
  }
  if (mode === null) {
    presentationOverrideByPane.delete(paneKey)
  } else {
    presentationOverrideByPane.set(paneKey, mode)
  }
  listeners.notify()
}

/** Switching sessions in a pane clears both the open subagent and its per-chat presentation override. */
export function resetNativeChatSubagentForSession(paneKey: string): void {
  const hadOpen = openByPane.delete(paneKey)
  const hadOverride = presentationOverrideByPane.delete(paneKey)
  openerByPane.delete(paneKey)
  promptFocusByPane.delete(paneKey)
  if (hadOpen || hadOverride) {
    listeners.notify()
  }
}

/** `paneKey` is the chat's status pane key; null returns the pane to its main agent. */
export function openNativeChatSubagent(paneKey: string, agentId: string | null): void {
  if ((openByPane.get(paneKey)?.agentId ?? null) === agentId) {
    return
  }
  if (promptFocusByPane.get(paneKey) !== agentId) {
    promptFocusByPane.delete(paneKey)
  }
  if (agentId === null) {
    openByPane.delete(paneKey)
  } else {
    if (!openByPane.has(paneKey) && document.activeElement) {
      openerByPane.set(paneKey, new WeakRef(document.activeElement))
    }
    openByPane.set(paneKey, { agentId, parentId: null })
  }
  listeners.notify()
}

/** Closes the pane's sheet to show the main agent's waiting prompt, which takes focus. */
export function closeNativeChatSubagentToPrompt(paneKey: string): void {
  if (openByPane.has(paneKey)) {
    openerByPane.set(paneKey, 'prompt')
  }
  openNativeChatSubagent(paneKey, null)
}

/** Swaps the pane's sheet to the subagent whose prompt waits; that prompt takes focus as it draws in the sheet. */
export function openNativeChatSubagentToPrompt(paneKey: string, agentId: string): void {
  promptFocusByPane.set(paneKey, agentId)
  openNativeChatSubagent(paneKey, agentId)
}

/** Whether this subagent's prompt, now in the pane's sheet, was asked for by Show; true once. */
export function takeNativeChatSubagentPromptFocus(paneKey: string, agentId: string): boolean {
  if (promptFocusByPane.get(paneKey) !== agentId) {
    return false
  }
  promptFocusByPane.delete(paneKey)
  return true
}

/** Where the pane's sheet hands focus back on close, once: what opened it, or its waiting prompt. */
export function takeNativeChatSubagentOpener(paneKey: string): Element | 'prompt' | undefined {
  const opener = openerByPane.get(paneKey)
  openerByPane.delete(paneKey)
  if (opener === 'prompt' || opener === undefined) {
    return opener
  }
  // A released view's opener is gone from the page; nothing to hand focus back to.
  const element = opener.deref()
  return element?.isConnected ? element : undefined
}

/** A closed or replaced chat tab takes its panes' open subagents with it. */
export function retireNativeChatSubagentViews(tabId: string): void {
  let retired = false
  const prefix = `${tabId}:`
  for (const paneKey of [...openByPane.keys(), ...presentationOverrideByPane.keys()]) {
    if (paneKey.startsWith(prefix)) {
      openByPane.delete(paneKey)
      presentationOverrideByPane.delete(paneKey)
      openerByPane.delete(paneKey)
      promptFocusByPane.delete(paneKey)
      retired = true
    }
  }
  if (retired) {
    listeners.notify()
  }
}

export function noteNativeChatSubagentParent(
  paneKey: string,
  agentId: string,
  parentId: string | null
): void {
  const open = openByPane.get(paneKey)
  if (open?.agentId === agentId && open.parentId !== parentId) {
    openByPane.set(paneKey, { agentId, parentId })
    listeners.notify()
  }
}

/** Back from a subagent: to the subagent that spawned it, else to the main agent. */
function backFromNativeChatSubagent(paneKey: string): void {
  openNativeChatSubagent(paneKey, openByPane.get(paneKey)?.parentId ?? null)
}

export function useNativeChatOpenSubagent(paneKey: string): NativeChatOpenSubagent | null {
  const read = useCallback(() => openByPane.get(paneKey) ?? null, [paneKey])
  return useSyncExternalStore(listeners.subscribe, read, read)
}

export function useNativeChatSubagentPresentationOverride(
  paneKey: string
): SubagentDetailPresentationMode | null {
  const read = useCallback(() => presentationOverrideByPane.get(paneKey) ?? null, [paneKey])
  return useSyncExternalStore(listeners.subscribe, read, read)
}

/**
 * Esc outside inputs, menus and other dialogs goes back a level. `fromTextFields`: the caller has
 * already kept the Esc from the field's own handlers, so a text field goes back a level too.
 */
export function closeNativeChatSubagentOnEscape(
  event: Pick<
    React.KeyboardEvent,
    'key' | 'defaultPrevented' | 'target' | 'currentTarget' | 'preventDefault'
  >,
  paneKey: string,
  fromTextFields = false
): void {
  const target = event.target
  if (
    event.key !== 'Escape' ||
    event.defaultPrevented ||
    !openByPane.has(paneKey) ||
    !(target instanceof Element) ||
    // Portaled menus bubble through React but sit outside this pane's DOM.
    !event.currentTarget.contains(target) ||
    (!fromTextFields && isEditableTarget(target)) ||
    target.closest(
      `[role="menu"], [role="listbox"], [role="dialog"]:not([${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}])`
    ) !== null
  ) {
    return
  }
  event.preventDefault()
  backFromNativeChatSubagent(paneKey)
}
