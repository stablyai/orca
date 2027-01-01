import {
  hasAgentShortcutContexts,
  rendererKeybindings
} from '../../../../window/renderer-focus-mirror'
import { textInputOwnsComposition } from '../../../../../shared/keybindings/text-input-shortcut-policy'
import { isAgentInjectingInput } from '../../../cdp/input/agent-input-injection'
import {
  isRecentTabSwitcherCommitRelease,
  matchesRecentTabSwitcherChord,
  nativeZoomCommandMatchesKeybindings,
  resolveWindowShortcutAction
} from '../../../../../shared/keybindings/window-shortcut-policy'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import type { BrowserPageZoomDirection } from '../../../../../shared/browser/site-settings/browser-page-zoom'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '../../../../../shared/keybindings/modifier-double-tap-detector'
import type { ResolveRenderer } from '../../browser-guest-renderer-target'
import { consumeRecentGuestWheelZoom } from '../browser-guest-wheel-zoom'
import {
  forwardGuestShortcutInput,
  type GuestShortcutForwardContext,
  type GuestShortcutInput,
  type IsMobileEmulatorEnabled,
  type ShouldForwardDictationShortcut
} from './browser-guest-shortcut-dispatch'

// Focused guest key events do not reach renderer shortcut handlers.
export function setupGuestShortcutForwarding(args: {
  /** A function for a guest that acts for whichever page it sits beside (extension side panels). */
  browserTabId: string | (() => string | null)
  guest: Electron.WebContents
  resolveRenderer: ResolveRenderer
  isLocalRenderer?: (renderer: Electron.WebContents) => boolean
  shouldForwardDictationShortcut?: ShouldForwardDictationShortcut
  isMobileEmulatorEnabled?: IsMobileEmulatorEnabled
  getKeybindings?: () => KeybindingOverrides | undefined
  getFloatingWorkspaceShortcutsActive?: () => boolean
  resolveWorktreeId?: (browserTabId: string) => string | null
  resolveWorkspaceId?: (browserTabId: string) => string | null
  /** False for plugin frames (see GuestShortcutForwardContext). */
  browserPage?: boolean
  /** Resolves the zoom target id for a non-browser-page guest that still owns page zoom. */
  pageZoomId?: () => string | null
}): () => void {
  const {
    browserTabId: browserTabIdSource,
    guest,
    resolveRenderer,
    isLocalRenderer,
    shouldForwardDictationShortcut,
    isMobileEmulatorEnabled,
    getKeybindings,
    getFloatingWorkspaceShortcutsActive,
    resolveWorktreeId,
    resolveWorkspaceId,
    browserPage,
    pageZoomId
  } = args
  const floatingWorkspaceShortcutsActive = (): boolean =>
    getFloatingWorkspaceShortcutsActive?.() === true
  let ctrlTabSwitching = false
  const doubleTapDetector = new ModifierDoubleTapDetector()
  const heldBotRowCodes = new Set<string>()
  const resetGestures = (): void => {
    doubleTapDetector.reset()
    heldBotRowCodes.clear()
  }

  const makeForwardContext = (browserTabId: string): GuestShortcutForwardContext => ({
    browserTabId,
    heldBotRowCodes,
    resolveRenderer,
    isLocalRenderer,
    shouldForwardDictationShortcut,
    isMobileEmulatorEnabled,
    resolveWorktreeId,
    resolveWorkspaceId,
    forwardBrowserPageZoom: (event: Electron.Event, direction: BrowserPageZoomDirection) => {
      event.preventDefault()
      const targetPageId = pageZoomId ? pageZoomId() : browserTabId
      if (!targetPageId) {
        return
      }
      resolveRenderer(browserTabId)?.send('ui:zoomBrowserPage', {
        browserPageId: targetPageId,
        direction
      })
    },
    browserPage,
    ownsPageZoom: Boolean(pageZoomId)
  })
  const fixedContext =
    typeof browserTabIdSource === 'string' ? makeForwardContext(browserTabIdSource) : null
  const currentContext = (): GuestShortcutForwardContext | null => {
    if (fixedContext) {
      return fixedContext
    }
    const browserTabId = typeof browserTabIdSource === 'function' ? browserTabIdSource() : null
    return browserTabId ? makeForwardContext(browserTabId) : null
  }

  const handler = (event: Electron.Event, input: Electron.Input): void => {
    // Widget keys with skipIfUnhandled and CDP keys bypass this hook even while injection is active.
    if (heldBotRowCodes.size && (input.type === 'keyUp' || !input.isAutoRepeat)) {
      heldBotRowCodes.delete(input.code)
    }
    if (event.defaultPrevented) {
      doubleTapDetector.reset()
      return
    }
    if (input.isAutoRepeat && heldBotRowCodes.has(input.code)) {
      event.preventDefault()
      return
    }
    // Agent-injected keys must not trigger Orca actions (#20595).
    if (isAgentInjectingInput(guest)) {
      return
    }
    const forwardContext = currentContext()
    if (!forwardContext) {
      return
    }
    const { browserTabId } = forwardContext
    const overrides = getKeybindings?.()
    const keybindings = hasAgentShortcutContexts()
      ? rendererKeybindings(
          resolveRenderer(browserTabId),
          overrides,
          resolveWorktreeId?.(browserTabId)
        )
      : overrides
    if (
      input.type === 'keyDown' &&
      matchesRecentTabSwitcherChord(input, process.platform, keybindings)
    ) {
      // Preventing Tab keydown suppresses the Control keyup that commits the switcher.
      ctrlTabSwitching = true
      const renderer = resolveRenderer(browserTabId)
      renderer?.send('ui:ctrlTabKeyDown', { shiftKey: input.shift === true })
      return
    }

    if (ctrlTabSwitching && isRecentTabSwitcherCommitRelease(input)) {
      event.preventDefault()
      ctrlTabSwitching = false
      const renderer = resolveRenderer(browserTabId)
      renderer?.send('ui:ctrlTabKeyUp')
      return
    }

    if (textInputOwnsComposition(input)) {
      doubleTapDetector.reset()
    } else if (input.type === 'keyDown' || input.type === 'keyUp') {
      const detected = doubleTapDetector.process(
        toModifierDoubleTapEvent({
          type: input.type,
          code: input.code,
          key: input.key,
          shift: input.shift,
          control: input.control,
          alt: input.alt,
          meta: input.meta,
          isAutoRepeat: input.isAutoRepeat
        }),
        Date.now()
      )
      if (detected) {
        const doubleTapInput: GuestShortcutInput = { doubleTapModifier: detected.modifier }
        forwardGuestShortcutInput(
          forwardContext,
          event,
          doubleTapInput,
          resolveWindowShortcutAction(doubleTapInput, process.platform, keybindings, {
            context: 'app',
            floatingWorkspaceShortcutsActive: floatingWorkspaceShortcutsActive()
          }),
          keybindings
        )
        return
      }
    }

    if (input.type !== 'keyDown') {
      return
    }
    // Resolve Alt+Arrow history shortcuts before dispatch applies its chord gate.
    const action = resolveWindowShortcutAction(input, process.platform, keybindings, {
      floatingWorkspaceShortcutsActive: floatingWorkspaceShortcutsActive()
    })
    forwardGuestShortcutInput(forwardContext, event, input, action, keybindings)
  }

  const zoomCommandHandler = (
    event: Electron.Event,
    zoomDirection: 'in' | 'out' | 'reset'
  ): void => {
    if (
      (browserPage === false && !pageZoomId) ||
      (zoomDirection !== 'in' && zoomDirection !== 'out')
    ) {
      return
    }
    // Deduplicate native zoom commands generated by the same modifier-wheel input.
    if (consumeRecentGuestWheelZoom(guest, zoomDirection)) {
      event.preventDefault()
      return
    }
    if (!nativeZoomCommandMatchesKeybindings(zoomDirection, process.platform, getKeybindings?.())) {
      return
    }
    currentContext()?.forwardBrowserPageZoom(event, zoomDirection)
  }

  guest.on('before-input-event', handler)
  guest.on('zoom-changed', zoomCommandHandler)
  guest.on('blur', resetGestures)
  return () => {
    try {
      guest.off('before-input-event', handler)
      guest.off('zoom-changed', zoomCommandHandler)
      guest.off('blur', resetGestures)
    } catch {
      // The guest may already be destroyed.
    }
  }
}
