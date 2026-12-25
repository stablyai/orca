import type { KeyboardEvent } from 'react'
import { useAppStore } from '@/store/index'
import { getContextualTour } from '../../../../shared/feature-education/contextual-tours/contextual-tours'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { runActiveNativeChatSplit } from '@/components/native-chat/pane/routing/native-chat-layout-actions'
import { requestActiveTerminalPaneSplit } from '@/components/tab-bar/pane-actions/request-active-terminal-pane-split'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import { shortcutProducesText } from '../../../../shared/keybindings/text-input-shortcut-policy'
import type { KeybindingOverrides } from '../../../../shared/keybindings/types'
import { getMeasurableContextualTourTarget } from '@/lib/contextual-tours/contextual-tour-gate'

const SKIP_BUTTON_SELECTOR = '[data-contextual-tour-dismiss]'

function matchContextualTourSplitDirection(
  event: globalThis.KeyboardEvent,
  keybindings: KeybindingOverrides | undefined
): 'right' | 'down' | null {
  if (event.repeat) {
    return null
  }
  const eventTarget = event.target
  if (
    eventTarget instanceof Element &&
    eventTarget.closest('[data-shortcut-recorder-active], .monaco-editor') !== null
  ) {
    return null
  }
  const platform = getShortcutPlatform()
  if (shortcutProducesText(event, platform) && isEditableTarget(eventTarget)) {
    return null
  }
  if (keybindingMatchesAction('terminal.splitRight', event, platform, keybindings)) {
    return 'right'
  }
  if (keybindingMatchesAction('terminal.splitDown', event, platform, keybindings)) {
    return 'down'
  }
  return null
}

export function handleContextualTourOverlayKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !isImeOwnedKeyboardEvent(event.nativeEvent)
  ) {
    const state = useAppStore.getState()
    const activeTourId = state.activeContextualTourId
    const step = activeTourId
      ? getContextualTour(activeTourId).steps[state.activeContextualTourStepIndex]
      : undefined
    const focusRoot =
      document.querySelector<HTMLElement>('[data-contextual-tour-panel]') ?? event.currentTarget
    const target = step ? getMeasurableContextualTourTarget(step.targetSelector)?.element : null
    if (hasVisibleOverlay({ ignoreContaining: target ? [focusRoot, target] : focusRoot })) {
      return
    }
    const skipButton =
      event.currentTarget.querySelector<HTMLButtonElement>(SKIP_BUTTON_SELECTOR) ??
      document.querySelector<HTMLButtonElement>(
        `[data-contextual-tour-panel] ${SKIP_BUTTON_SELECTOR}`
      )
    if (!skipButton) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    skipButton.click()
  }

  // Leave highlighted UI keyboard-reachable, matching pointer access through the non-modal overlay.
}

export function handleContextualTourGlobalKeyDown(event: globalThis.KeyboardEvent): void {
  const state = useAppStore.getState()
  const activeTourId = state.activeContextualTourId
  if (!activeTourId || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) {
    return
  }

  const step = getContextualTour(activeTourId).steps[state.activeContextualTourStepIndex]
  const isEscape = event.key === 'Escape'
  const splitActionKind =
    !isEscape &&
    (step?.primaryAction?.kind === 'split-chat-pane' ||
      step?.primaryAction?.kind === 'split-terminal-pane')
      ? step.primaryAction.kind
      : null
  const splitDirection = splitActionKind
    ? matchContextualTourSplitDirection(event, state.keybindings)
    : null
  if (!isEscape && !splitDirection) {
    return
  }

  const overlay = document.querySelector<HTMLElement>('[data-contextual-tour-overlay]')
  const focusRoot = document.querySelector<HTMLElement>('[data-contextual-tour-panel]') ?? overlay
  if (!overlay || !focusRoot) {
    return
  }
  const target = step ? getMeasurableContextualTourTarget(step.targetSelector)?.element : null
  // A menu containing the lesson's target belongs to the tour; other popups own Escape first.
  if (hasVisibleOverlay({ ignoreContaining: target ? [focusRoot, target] : focusRoot })) {
    return
  }

  if (isEscape) {
    event.preventDefault()
    event.stopImmediatePropagation()
    const skipButton = focusRoot.querySelector<HTMLButtonElement>(SKIP_BUTTON_SELECTOR)
    if (skipButton) {
      skipButton.click()
    }
    return
  }

  if (!splitActionKind || !splitDirection) {
    return
  }

  const eventTarget = event.target
  if (
    eventTarget instanceof Element &&
    eventTarget.closest('[data-floating-workspace-surface-frame]') !== null
  ) {
    return
  }
  if (splitActionKind === 'split-chat-pane') {
    if (
      isEditableTarget(eventTarget) &&
      !(eventTarget instanceof Element && eventTarget.closest('[data-native-chat-root="true"]'))
    ) {
      return
    }
    const worktreeId = state.activeWorktreeId
    const groupId = worktreeId ? (state.activeGroupIdByWorktree[worktreeId] ?? null) : null
    if (!runActiveNativeChatSplit(worktreeId, groupId, splitDirection)) {
      return
    }
  } else {
    // Let a focused xterm handle its own split shortcut so terminal-first policy and notifications still apply.
    if (
      eventTarget instanceof HTMLElement &&
      eventTarget.classList.contains('xterm-helper-textarea')
    ) {
      return
    }
    if (
      isEditableTarget(eventTarget) ||
      !state.activeTabId ||
      (state.activeTabType !== undefined && state.activeTabType !== 'terminal')
    ) {
      return
    }
    requestActiveTerminalPaneSplit({
      tabId: state.activeTabId,
      direction: splitDirection === 'right' ? 'vertical' : 'horizontal'
    })
  }

  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
}
