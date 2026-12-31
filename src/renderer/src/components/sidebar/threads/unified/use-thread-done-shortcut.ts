import { useEffect } from 'react'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { getKeybindingContext } from '@/lib/app-commands/app-command-input'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { isEventTargetInsideFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { launchPaneKey } from '../thread-record'
import { plainTerminalKey } from './plain-terminal-threads'
import { useUnifiedThreads, type UnifiedThreadActions } from './unified-threads-store'

const ACTION = 'thread.markAsDone'
// The list and host see the same keydown. The reader counts each event once.
const doubleTap = createKeyboardDoubleTapReader()

// The list may be folded or paused. Check the focused surface against the live front tab.
function activeThread(target: Element): string | undefined {
  const state = useAppStore.getState()
  const tab = selectFrontTab(state)
  if (!tab || selectWorktreeCreationSurfaceShown(state)) {
    return
  }
  const onTab = target.closest<HTMLElement>('[data-tab-id]')?.dataset.tabId === tab.id
  if (tab.contentType === 'agent-session') {
    const pane = target.closest<HTMLElement>('[data-structured-agent-session-overlay-tab-id]')
    return onTab || pane?.dataset.structuredAgentSessionOverlayTabId === tab.id
      ? chatPaneKey(tab.entityId)
      : undefined
  }
  const terminal = target.closest<HTMLElement>('[data-terminal-tab-id]')
  if (
    tab.contentType !== 'terminal' ||
    (!onTab && terminal?.dataset.terminalTabId !== tab.entityId)
  ) {
    return
  }
  const id = tab.entityId
  const leaf = state.terminalLayoutsByTabId[id]?.activeLeafId
  // Tabbing to a sibling split's header does not select that split.
  const focusedLeaf =
    terminal?.dataset.paneTitleLeafId ??
    target.closest<HTMLElement>('.pane[data-leaf-id]')?.dataset.leafId
  if (focusedLeaf && focusedLeaf !== leaf) {
    return
  }
  const { threadPanes } = useUnifiedThreads.getState()
  return (
    [launchPaneKey(id), plainTerminalKey(id)].find((key) => threadPanes.has(key)) ??
    (leaf && isTerminalLeafId(leaf) ? makePaneKey(id, leaf) : undefined)
  )
}

/** Only the list supplies its focus-preserving archive action. Never fall back from a row to a tab. */
export function handleThreadDoneShortcut(
  event: KeyboardEvent,
  archiveRow?: UnifiedThreadActions['archive']
): void {
  const { target } = event
  const { keybindings, settings, activeModal } = useAppStore.getState()
  if (!keybindings?.[ACTION]?.length) {
    return
  }
  const detected = doubleTap.readKeyDown(event)
  const input = detected ? { doubleTapModifier: detected.modifier } : event
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.key === 'Process' ||
    event.getModifierState('AltGraph') ||
    activeModal !== 'none' ||
    !(target instanceof Element) ||
    !keybindingMatchesAction(ACTION, input, getShortcutPlatform(), keybindings, {
      context: getKeybindingContext(target),
      terminalShortcutPolicy: settings?.terminalShortcutPolicy
    }) ||
    textFieldClaimsActionKey(event, ACTION) ||
    document.querySelector('[data-shortcut-recorder-active]') ||
    isEventTargetInsideFloatingWorkspacePanel(target) ||
    hasVisibleOverlay()
  ) {
    return
  }
  const key = archiveRow
    ? target.closest<HTMLElement>('[data-thread-list-row]')?.dataset.threadListRow
    : activeThread(target)
  const { actions, records, threadPanes } = useUnifiedThreads.getState()
  if (!actions || !key || (!archiveRow && !threadPanes.has(key))) {
    return
  }
  const record = records.get(key)
  // A previously done thread can be back in the live list while a worker waits for input.
  // Let archive report that it is running, but leave the Done section alone.
  if (!record || record.pendingClose || target.closest('[data-thread-list-done]')) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) {
    const archive = archiveRow ?? actions.archive
    archive(key, { undoToast: true })
  }
}

/** The host outlives the list, so the active pane's shortcut works with the sidebar closed. */
export function useActiveThreadDoneShortcut(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => handleThreadDoneShortcut(event)
    const onKeyUp = (event: KeyboardEvent): void => {
      if (useAppStore.getState().keybindings?.[ACTION]?.length) {
        doubleTap.readKeyUp(event)
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', onKeyUp)
    window.addEventListener('blur', doubleTap.reset)
    return () => {
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', onKeyUp)
      window.removeEventListener('blur', doubleTap.reset)
      doubleTap.reset()
    }
  }, [])
}
