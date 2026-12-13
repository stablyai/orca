// Which subagent each chat pane shows in its sheet; session-only, never persisted.

import { useCallback, useSyncExternalStore } from 'react'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import type { OrchestrationSessionWorker } from '../../../../../shared/orchestration-session-workers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Marks the pane's subagent sheet, the one dialog whose Esc goes back a level. */
export const NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE = 'data-native-chat-subagent-sheet'
/** The sheet's Close, which takes focus a vanished Stop dropped. */
export const NATIVE_CHAT_SUBAGENT_SHEET_CLOSE_ATTRIBUTE = 'data-native-chat-subagent-sheet-close'

/** The subagent a transcript shows (null: the conversation) and how its pane switches. */
export type NativeChatSubagentView = {
  agentId: string | null
  open: (agentId: string | null) => void
  /** The open view names the subagent that spawned it, which the header and Esc return to. */
  noteParent?: (parentId: string | null) => void
  /** Present on the sheet's view: what its header offers beyond the switcher. */
  sheet?: NativeChatSubagentSheetControls
}

export type NativeChatSubagentSheetControls = {
  titleId: string
  /** The subagent's Stop, which shows while it can be stopped. */
  stop?: React.ReactNode
  /** Which agent waits on the person: undefined none, null the main agent. */
  waiting?: string | null
  /** Closes the sheet, or swaps it, to where the waiting prompt shows. */
  showWaiting: (agentId: string | null) => void
}

export type NativeChatPreviewWorker = Pick<
  OrchestrationSessionWorker,
  | 'dispatchId'
  | 'title'
  | 'host'
  | 'hostEnvironmentId'
  | 'chatSessionId'
  | 'state'
  | 'pendingQuestion'
  | 'settledAt'
  | 'progressNote'
  | 'summary'
> & { startedAt?: number; worktreeId?: string | null }

export type NativeChatWorkerPreview = {
  worker: NativeChatPreviewWorker
  target: RuntimeClientTarget
  prompt: string
  childPath?: readonly string[]
  parent?: NativeChatWorkerPreview
}

export type NativeChatOpenSubagent = {
  agentId: string
  parentId: string | null
  workerPreview?: NativeChatWorkerPreview
}

const openByPane = new Map<string, NativeChatOpenSubagent>()
// What had focus when the sheet opened, to hand it back on close; 'prompt': the pane's waiting prompt. Held weakly:
// the opener lives in a chat view that can be released while the sheet stays open, and must not keep its DOM.
const openerByPane = new Map<string, WeakRef<Element> | 'prompt'>()
// The subagent a Show swapped the sheet to; its waiting prompt takes focus as it moves into the sheet.
const promptFocusByPane = new Map<string, string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function publish(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** `paneKey` is the chat's status pane key; null returns the pane to its main agent. */
export function openNativeChatSubagent(paneKey: string, agentId: string | null): void {
  setOpenNativeChatSheet(paneKey, agentId === null ? null : { agentId, parentId: null })
}

export function openNativeChatWorkerPreview(
  paneKey: string,
  preview: NativeChatWorkerPreview
): void {
  setOpenNativeChatSheet(paneKey, {
    agentId: `orchestration-worker:${preview.worker.dispatchId}${
      preview.childPath?.length ? `:${JSON.stringify(preview.childPath)}` : ''
    }`,
    parentId: null,
    workerPreview: preview
  })
}

function setOpenNativeChatSheet(paneKey: string, view: NativeChatOpenSubagent | null): void {
  const agentId = view?.agentId ?? null
  if ((openByPane.get(paneKey)?.agentId ?? null) === agentId) {
    return
  }
  if (promptFocusByPane.get(paneKey) !== agentId) {
    promptFocusByPane.delete(paneKey)
  }
  if (view === null) {
    openByPane.delete(paneKey)
  } else {
    if (!openByPane.has(paneKey) && document.activeElement) {
      openerByPane.set(paneKey, new WeakRef(document.activeElement))
    }
    openByPane.set(paneKey, view)
  }
  publish()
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
  for (const paneKey of openByPane.keys()) {
    if (paneKey.startsWith(`${tabId}:`)) {
      openByPane.delete(paneKey)
      openerByPane.delete(paneKey)
      promptFocusByPane.delete(paneKey)
      retired = true
    }
  }
  if (retired) {
    publish()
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
    publish()
  }
}

/** Back from a subagent: to the subagent that spawned it, else to the main agent. */
export function backFromNativeChatSubagent(paneKey: string): void {
  const open = openByPane.get(paneKey)
  const preview = open?.workerPreview
  if (preview?.childPath?.length) {
    openNativeChatWorkerPreview(paneKey, { ...preview, childPath: preview.childPath.slice(0, -1) })
    return
  }
  if (preview?.parent) {
    openNativeChatWorkerPreview(paneKey, preview.parent)
    return
  }
  openNativeChatSubagent(paneKey, open?.parentId ?? null)
}

export function useNativeChatOpenSubagent(paneKey: string): NativeChatOpenSubagent | null {
  const read = useCallback(() => openByPane.get(paneKey) ?? null, [paneKey])
  return useSyncExternalStore(subscribe, read, read)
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
