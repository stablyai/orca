import type { PreloadApi } from '../../../../../preload/api-types'
import { normalizeTerminalShortcutPolicy } from '../../../../../shared/keybindings/effective'
import { ModifierDoubleTapDetector } from '../../../../../shared/keybindings/modifier-double-tap-detector'
import type {
  KeybindingFileSnapshot,
  KeybindingMatchOptions
} from '../../../../../shared/keybindings/types'
import { isMarkdownEditorReservedChord } from '../../../../../shared/keybindings/window-shortcut-dispatch'
import {
  matchesRecentTabSwitcherChord,
  resolveWindowShortcutAction
} from '../../../../../shared/keybindings/window-shortcut-policy'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import {
  getWebKeybindingSnapshot,
  webKeybindingListeners,
  type WebKeybindingsApi
} from '../keybindings/web-keybindings-api'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import {
  HOST_VOICE_STORAGE_KEY,
  KEYBINDINGS_STORAGE_KEY,
  SETTINGS_STORAGE_KEY
} from '../web-storage'
import type { WebSettingsApi } from './web-preferences-store'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'
import {
  dispatchResolvedWebShortcutAction,
  effectiveWebVoiceSettings,
  elementMatchesClosest,
  hasDoubleTapOverride,
  isComposingShortcutEvent,
  isDoubleTapBlockedByComposition,
  isXtermHelperTextareaTarget,
  readStoredWebShortcutSettings,
  toWebDoubleTapEvent,
  type WebShortcutSettingsSnapshot,
  type WebUiFocusMirrorState
} from './web-ui-shortcut-dispatch'
import {
  createWebUiShortcutEmitter,
  type WebUiShortcutEventListeners
} from './web-ui-shortcut-emitter'

export type WebUiFocusMirrorControls = Pick<
  PreloadApi['ui'],
  | 'setMarkdownEditorFocused'
  | 'setTerminalInputFocused'
  | 'setFloatingFocus'
  | 'setShortcutRecorderFocused'
>

export type WebUiGlobalShortcuts = {
  focusControls: WebUiFocusMirrorControls
  listeners: WebUiShortcutEventListeners
}

export type CreateWebUiGlobalShortcutsOptions = {
  keybindings?: Pick<WebKeybindingsApi, 'onChanged'>
  settings?: Pick<Partial<WebSettingsApi>, 'onChanged'>
}

/** Browser-side counterpart to Electron's main-window shortcut routing and focus mirror. */
export function createWebUiGlobalShortcuts(
  options: CreateWebUiGlobalShortcutsOptions = {}
): WebUiGlobalShortcuts {
  const focus: WebUiFocusMirrorState = {
    markdownEditorFocused: false,
    terminalInputFocused: false,
    floatingTerminalInputFocused: false,
    floatingPanelFocused: false,
    shortcutRecorderFocused: false
  }

  const doubleTapDetector = new ModifierDoubleTapDetector()
  let detachRuntimeListeners: (() => void) | null = null
  let snapshot: KeybindingFileSnapshot | null = null
  let doubleTapEnabled = false
  let cachedSettings: WebShortcutSettingsSnapshot = {
    terminalShortcutPolicy: 'orca-first',
    voice: undefined,
    voiceOwner: null
  }

  const applySnapshot = (next: KeybindingFileSnapshot): void => {
    snapshot = next
    const nextDoubleTap = hasDoubleTapOverride(next.overrides)
    if (!nextDoubleTap && doubleTapEnabled) {
      doubleTapDetector.reset()
    }
    doubleTapEnabled = nextDoubleTap
  }

  const isShortcutRecorderActive = (target: EventTarget | null): boolean =>
    focus.shortcutRecorderFocused ||
    elementMatchesClosest(target, '[data-shortcut-recorder-active]') ||
    elementMatchesClosest(document.activeElement, '[data-shortcut-recorder-active]')

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isShortcutRecorderActive(event.target) || isComposingShortcutEvent(event)) {
      doubleTapDetector.reset()
      return
    }

    const currentSnapshot = snapshot
    if (!currentSnapshot) {
      return
    }

    const { platform, overrides: keybindings } = currentSnapshot
    const floatingWorkspaceShortcutsActive =
      currentSnapshot.floatingWorkspaceShortcutsActive === true
    const { terminalShortcutPolicy } = cachedSettings
    const activeOwner = zcodePlanSiteOwner(requireActiveEnvironmentOrNull())
    const voiceSettings =
      cachedSettings.voiceOwner === activeOwner ? cachedSettings.voice : undefined
    const terminalShortcutContext: KeybindingMatchOptions = {
      context:
        focus.terminalInputFocused ||
        focus.floatingTerminalInputFocused ||
        isXtermHelperTextareaTarget(event.target)
          ? 'terminal'
          : 'app',
      terminalShortcutPolicy
    }

    if (doubleTapEnabled) {
      if (isDoubleTapBlockedByComposition(event)) {
        doubleTapDetector.reset()
      } else {
        const detected = doubleTapDetector.process(
          toWebDoubleTapEvent(event, 'keyDown'),
          Date.now()
        )
        if (detected && !event.defaultPrevented) {
          const doubleTapAction = resolveWindowShortcutAction(
            { type: 'keyDown', doubleTapModifier: detected.modifier },
            platform,
            keybindings,
            { context: 'app', terminalShortcutPolicy, floatingWorkspaceShortcutsActive }
          )
          if (
            doubleTapAction &&
            dispatchResolvedWebShortcutAction({
              event,
              action: doubleTapAction,
              emitter,
              focus,
              voiceSettings,
              isAutoRepeat: false,
              focusedShortcutContext: terminalShortcutContext,
              input: {
                key: event.key,
                code: event.code,
                altKey: event.altKey,
                metaKey: event.metaKey,
                ctrlKey: event.ctrlKey,
                shiftKey: event.shiftKey,
                isComposing: event.isComposing,
                doubleTapModifier: detected.modifier
              },
              platform,
              keybindings
            })
          ) {
            return
          }
        }
      }
    }

    if (event.defaultPrevented) {
      return
    }

    // Window shortcuts always require a modifier (or Shift+Insert); skip plain typing keystrokes in O(1).
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !(event.shiftKey && event.key === 'Insert')
    ) {
      return
    }

    if (matchesRecentTabSwitcherChord(event, platform, keybindings, terminalShortcutContext)) {
      return
    }

    if (focus.markdownEditorFocused && isMarkdownEditorReservedChord(event, platform)) {
      return
    }

    const action = resolveWindowShortcutAction(event, platform, keybindings, {
      ...terminalShortcutContext,
      floatingWorkspaceShortcutsActive
    })
    if (!action) {
      return
    }

    dispatchResolvedWebShortcutAction({
      event,
      action,
      emitter,
      focus,
      voiceSettings,
      isAutoRepeat: event.repeat,
      focusedShortcutContext: terminalShortcutContext,
      input: event,
      platform,
      keybindings
    })
  }

  const onKeyUp = (event: KeyboardEvent): void => {
    if (!doubleTapEnabled) {
      return
    }
    if (isShortcutRecorderActive(event.target) || isDoubleTapBlockedByComposition(event)) {
      doubleTapDetector.reset()
      return
    }
    doubleTapDetector.process(toWebDoubleTapEvent(event, 'keyUp'), Date.now())
  }

  const onBlur = (): void => doubleTapDetector.reset()

  const attach = (): void => {
    if (detachRuntimeListeners) {
      return
    }
    applySnapshot(getWebKeybindingSnapshot())
    cachedSettings = readStoredWebShortcutSettings()

    const unsubscribeKeybindings = options.keybindings
      ? options.keybindings.onChanged(applySnapshot)
      : (() => {
          webKeybindingListeners.add(applySnapshot)
          const onKeybindingStorage = (event: StorageEvent): void => {
            if (event.key === KEYBINDINGS_STORAGE_KEY) {
              applySnapshot(getWebKeybindingSnapshot())
            }
          }
          window.addEventListener('storage', onKeybindingStorage)
          return () => {
            webKeybindingListeners.delete(applySnapshot)
            window.removeEventListener('storage', onKeybindingStorage)
          }
        })()

    const unsubscribeSettings = options.settings?.onChanged?.((updates) => {
      if ('terminalShortcutPolicy' in updates) {
        cachedSettings = {
          ...cachedSettings,
          terminalShortcutPolicy: normalizeTerminalShortcutPolicy(updates.terminalShortcutPolicy)
        }
      }
      if ('voice' in updates) {
        cachedSettings = {
          ...cachedSettings,
          voice: effectiveWebVoiceSettings(updates.voice),
          voiceOwner: zcodePlanSiteOwner(requireActiveEnvironmentOrNull())
        }
      }
    })
    const onSettingsStorage = ({ key }: StorageEvent): void => {
      if (key === SETTINGS_STORAGE_KEY || key === HOST_VOICE_STORAGE_KEY || key === null) {
        cachedSettings = readStoredWebShortcutSettings()
      }
    }

    addAppKeyListener('keydown', onKeyDown, { first: true })
    addAppKeyListener('keyup', onKeyUp, { first: true })
    window.addEventListener('blur', onBlur)
    window.addEventListener('storage', onSettingsStorage)

    detachRuntimeListeners = () => {
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('storage', onSettingsStorage)
      unsubscribeKeybindings()
      unsubscribeSettings?.()
      doubleTapDetector.reset()
      snapshot = null
      doubleTapEnabled = false
      cachedSettings = { terminalShortcutPolicy: 'orca-first', voice: undefined, voiceOwner: null }
    }
  }

  const emitter = createWebUiShortcutEmitter({
    onAttach: attach,
    onDetach: () => {
      detachRuntimeListeners?.()
      detachRuntimeListeners = null
    }
  })

  return {
    focusControls: {
      setMarkdownEditorFocused: (focused) => {
        focus.markdownEditorFocused = focused === true
      },
      setTerminalInputFocused: (focused) => {
        focus.terminalInputFocused = focused === true
      },
      setFloatingFocus: (state) => {
        const terminal = state.terminalFocused === true
        const panel = state.panelFocused === true
        focus.floatingTerminalInputFocused = terminal
        focus.floatingPanelFocused = panel || terminal
      },
      setShortcutRecorderFocused: (focused) => {
        focus.shortcutRecorderFocused = focused === true
        if (focus.shortcutRecorderFocused) {
          doubleTapDetector.reset()
        }
      }
    },
    listeners: emitter.listeners
  }
}
