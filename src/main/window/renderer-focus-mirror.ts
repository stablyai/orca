import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  agentShortcutOverrides,
  type AgentShortcutContext
} from '#shared/keybindings/keybinding-feature-gates'
import type { KeybindingOverrides } from '#shared/keybindings/types'

type RendererFocusState = {
  markdownEditorFocused: boolean
  terminalInputFocused: boolean
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
  shortcutRecorderFocused: boolean
  sandboxedFrameFocused: boolean
  onSandboxedFrameFocusChange?: (focused: boolean) => void
}

type RendererFocusMirror = {
  isFloatingPanelFocused: () => boolean
  isFloatingTerminalInputFocused: () => boolean
  isMarkdownEditorFocused: () => boolean
  isSandboxedFrameFocused: () => boolean
  isShortcutRecorderFocused: () => boolean
  isTerminalInputFocused: () => boolean
  reset: () => void
  dispose: () => void
}

const MARKDOWN_FOCUS_CHANNEL = 'ui:setMarkdownEditorFocused'
const TERMINAL_INPUT_FOCUS_CHANNEL = 'ui:setTerminalInputFocused'
const FLOATING_FOCUS_CHANNEL = 'ui:setFloatingFocus'
const AGENT_SHORTCUT_CHANNEL = 'ui:setAgentShortcutContext'
const SHORTCUT_RECORDER_FOCUS_CHANNEL = 'ui:setShortcutRecorderFocused'
const SANDBOXED_FRAME_FOCUS_CHANNEL = 'ui:setSandboxedFrameFocused'

const stateBySender = new Map<WebContents, RendererFocusState>()
const shortcutRecorderListeners = new Set<(focused: boolean) => void>()
let sharedListenersInstalled = false

export function isRendererShortcutRecorderFocused(webContents: WebContents): boolean {
  return stateBySender.get(webContents)?.shortcutRecorderFocused === true
}

export function isAnyShortcutRecorderFocused(): boolean {
  for (const state of stateBySender.values()) {
    if (state.shortcutRecorderFocused) {
      return true
    }
  }
  return false
}

export function onAnyShortcutRecorderFocusChange(listener: (focused: boolean) => void): () => void {
  shortcutRecorderListeners.add(listener)
  return () => {
    shortcutRecorderListeners.delete(listener)
  }
}

function notifyShortcutRecorderListeners(): void {
  const focused = isAnyShortcutRecorderFocused()
  for (const listener of shortcutRecorderListeners) {
    listener(focused)
  }
}

function onMarkdownEditorFocused(event: IpcMainEvent, focused: unknown): void {
  const state = stateBySender.get(event.sender)
  if (state) {
    state.markdownEditorFocused = focused === true
  }
}

function onTerminalInputFocused(event: IpcMainEvent, focused: unknown): void {
  const state = stateBySender.get(event.sender)
  if (state) {
    state.terminalInputFocused = focused === true
  }
}

function onFloatingFocus(event: IpcMainEvent, rawState: unknown): void {
  const state = stateBySender.get(event.sender)
  if (!state) {
    return
  }
  const hasPayload = typeof rawState === 'object' && rawState !== null
  const terminal = hasPayload && 'terminalFocused' in rawState && rawState.terminalFocused === true
  const panel = hasPayload && 'panelFocused' in rawState && rawState.panelFocused === true
  state.floatingTerminalInputFocused = terminal
  // Terminal focus implies panel routing ownership even if a sender reports panel=false.
  state.floatingPanelFocused = panel || terminal
}

const shortcutsBySender = new Map<
  WebContents,
  {
    context: AgentShortcutContext
    cached?: { source: KeybindingOverrides } & ReturnType<typeof agentShortcutOverrides>
  }
>()

export function hasAgentShortcutContexts(): boolean {
  return shortcutsBySender.size > 0
}

function onAgentShortcutContext(event: IpcMainEvent, context: AgentShortcutContext | null): void {
  if (!stateBySender.has(event.sender)) {
    return
  }
  if (
    context &&
    (context.worktreeId === null || typeof context.worktreeId === 'string') &&
    Array.isArray(context.disabled) &&
    Array.isArray(context.floating) &&
    context.disabled.every((id) => typeof id === 'string') &&
    context.floating.every((id) => typeof id === 'string')
  ) {
    shortcutsBySender.set(event.sender, { context })
  } else {
    shortcutsBySender.delete(event.sender)
  }
}

/** Apply only this window's agent preferences on top of main's feature gates. */
export function rendererKeybindings(
  renderer: WebContents | null | undefined,
  overrides: KeybindingOverrides | undefined,
  worktreeId?: string | null
): KeybindingOverrides | undefined {
  const scope = renderer && shortcutsBySender.get(renderer)
  if (!scope || !overrides) {
    return overrides
  }
  const floating = worktreeId
    ? worktreeId === FLOATING_TERMINAL_WORKTREE_ID
    : stateBySender.get(renderer)?.floatingPanelFocused
  if (worktreeId && !floating && worktreeId !== scope.context.worktreeId) {
    return overrides
  }
  if (scope.cached?.source !== overrides) {
    scope.cached = { source: overrides, ...agentShortcutOverrides(overrides, scope.context) }
  }
  return floating ? scope.cached.floating : scope.cached.active
}

function onShortcutRecorderFocused(event: IpcMainEvent, focused: unknown): void {
  const state = stateBySender.get(event.sender)
  if (!state) {
    return
  }
  const next = focused === true
  if (state.shortcutRecorderFocused === next) {
    return
  }
  state.shortcutRecorderFocused = next
  notifyShortcutRecorderListeners()
}

function updateSandboxedFrameFocused(state: RendererFocusState, focused: boolean): void {
  if (state.sandboxedFrameFocused === focused) {
    return
  }
  state.sandboxedFrameFocused = focused
  state.onSandboxedFrameFocusChange?.(focused)
}

function onSandboxedFrameFocused(event: IpcMainEvent, focused: unknown): void {
  const state = stateBySender.get(event.sender)
  if (state) {
    updateSandboxedFrameFocused(state, focused === true)
  }
}

function ensureSharedListenersInstalled(): void {
  if (sharedListenersInstalled || typeof ipcMain?.on !== 'function') {
    return
  }
  sharedListenersInstalled = true
  // Single listener per channel keyed by sender avoids MaxListenersExceeded as windows open.
  ipcMain.on(MARKDOWN_FOCUS_CHANNEL, onMarkdownEditorFocused)
  ipcMain.on(TERMINAL_INPUT_FOCUS_CHANNEL, onTerminalInputFocused)
  ipcMain.on(FLOATING_FOCUS_CHANNEL, onFloatingFocus)
  ipcMain.on(AGENT_SHORTCUT_CHANNEL, onAgentShortcutContext)
  ipcMain.on(SHORTCUT_RECORDER_FOCUS_CHANNEL, onShortcutRecorderFocused)
  ipcMain.on(SANDBOXED_FRAME_FOCUS_CHANNEL, onSandboxedFrameFocused)
}

function uninstallSharedListenersIfEmpty(): void {
  if (!sharedListenersInstalled || stateBySender.size > 0) {
    return
  }
  sharedListenersInstalled = false
  if (typeof ipcMain?.removeListener === 'function') {
    ipcMain.removeListener(MARKDOWN_FOCUS_CHANNEL, onMarkdownEditorFocused)
    ipcMain.removeListener(TERMINAL_INPUT_FOCUS_CHANNEL, onTerminalInputFocused)
    ipcMain.removeListener(FLOATING_FOCUS_CHANNEL, onFloatingFocus)
    ipcMain.removeListener(AGENT_SHORTCUT_CHANNEL, onAgentShortcutContext)
    ipcMain.removeListener(SHORTCUT_RECORDER_FOCUS_CHANNEL, onShortcutRecorderFocused)
    ipcMain.removeListener(SANDBOXED_FRAME_FOCUS_CHANNEL, onSandboxedFrameFocused)
  }
}

/** Mirror a full-window renderer's focus carve-outs for main-process shortcut routing. */
export function installRendererFocusMirror(
  contents: WebContents,
  options?: { onSandboxedFrameFocusChange?: (focused: boolean) => void }
): RendererFocusMirror {
  const state: RendererFocusState = {
    markdownEditorFocused: false,
    terminalInputFocused: false,
    floatingTerminalInputFocused: false,
    floatingPanelFocused: false,
    shortcutRecorderFocused: false,
    sandboxedFrameFocused: false,
    onSandboxedFrameFocusChange: options?.onSandboxedFrameFocusChange
  }
  stateBySender.set(contents, state)
  ensureSharedListenersInstalled()

  const reset = (): void => {
    state.markdownEditorFocused = false
    state.terminalInputFocused = false
    state.floatingTerminalInputFocused = false
    state.floatingPanelFocused = false
    shortcutsBySender.delete(contents)
    const wasRecorderFocused = state.shortcutRecorderFocused
    state.shortcutRecorderFocused = false
    if (wasRecorderFocused) {
      notifyShortcutRecorderListeners()
    }
    updateSandboxedFrameFocused(state, false)
  }

  let disposed = false
  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    reset()
    if (stateBySender.get(contents) === state) {
      stateBySender.delete(contents)
    }
    uninstallSharedListenersIfEmpty()
  }

  return {
    isFloatingPanelFocused: () => state.floatingPanelFocused,
    isFloatingTerminalInputFocused: () => state.floatingTerminalInputFocused,
    isMarkdownEditorFocused: () => state.markdownEditorFocused,
    isSandboxedFrameFocused: () => state.sandboxedFrameFocused,
    isShortcutRecorderFocused: () => state.shortcutRecorderFocused,
    isTerminalInputFocused: () => state.terminalInputFocused,
    reset,
    dispose
  }
}
