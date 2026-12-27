import {
  shortcutProducesText,
  textInputOwnsComposition
} from '#shared/keybindings/text-input-shortcut-policy'
import { KEYBINDING_DEFINITIONS } from '#shared/keybindings/definitions'
import {
  collectActiveKeybindingSequences,
  KeybindingSequenceMatcher
} from '#shared/keybindings/sequence-matcher'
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

const closeDefinitions = KEYBINDING_DEFINITIONS.filter(({ id }) => id === 'tab.close')

function handleGuestCloseSequence(
  matcher: KeybindingSequenceMatcher,
  ctx: GuestShortcutForwardContext,
  event: Electron.Event,
  input: Electron.Input,
  keybindings: KeybindingOverrides | undefined
): boolean {
  if (
    input.type !== 'keyDown' ||
    (!matcher.isPending() && !keybindings?.['tab.close']?.some((binding) => binding.includes(' ')))
  ) {
    return false
  }
  if (textInputOwnsComposition(input) || shortcutProducesText(input, process.platform)) {
    matcher.reset()
    return true
  }
  if (input.isAutoRepeat) {
    if (!matcher.isPending()) {
      return false
    }
    event.preventDefault()
    return true
  }
  const entries = collectActiveKeybindingSequences({
    platform: process.platform,
    overrides: keybindings,
    definitions: closeDefinitions
  })
  const result = matcher.step(input, entries, process.platform, 'browser')
  if (result.type === 'pass') {
    return false
  }
  event.preventDefault()
  if (result.type === 'matched') {
    const renderer = ctx.resolveRenderer(ctx.browserTabId)
    if (ctx.browserPage === false) {
      renderer?.send('ui:closeActiveTab')
    } else {
      // Guest focus may leave active-tab state stale in splits.
      renderer?.send('ui:closeActiveTab', { sourceId: ctx.browserTabId })
    }
  }
  return true
}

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
  const closeSequence = new KeybindingSequenceMatcher()
  let pendingPageId: string | null = null
  const resetGestures = (): void => {
    doubleTapDetector.reset()
    closeSequence.reset()
    pendingPageId = null
  }
  const onMouse = (_event: Electron.Event, input: Electron.MouseInputEvent): void => {
    if (input.type === 'mouseDown') {
      resetGestures()
    }
  }

  const makeForwardContext = (browserTabId: string): GuestShortcutForwardContext => ({
    browserTabId,
    resolveRenderer,
    isLocalRenderer,
    shouldForwardDictationShortcut,
    isMobileEmulatorEnabled,
    getKeybindings,
    getFloatingWorkspaceShortcutsActive,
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
    if (event.defaultPrevented) {
      resetGestures()
      return
    }
    // Agent-injected keys must not trigger Orca actions (#20595).
    if (isAgentInjectingInput(guest)) {
      return
    }
    const forwardContext = currentContext()
    if (pendingPageId !== null && pendingPageId !== forwardContext?.browserTabId) {
      resetGestures()
    }
    if (!forwardContext) {
      return
    }
    const { browserTabId } = forwardContext
    const keybindings = getKeybindings?.()
    if (handleGuestCloseSequence(closeSequence, forwardContext, event, input, keybindings)) {
      doubleTapDetector.reset()
      pendingPageId = closeSequence.isPending() ? browserTabId : null
      return
    }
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
          })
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
    forwardGuestShortcutInput(forwardContext, event, input, action)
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
  guest.on('before-mouse-event', onMouse)
  return () => {
    try {
      guest.off('before-input-event', handler)
      guest.off('zoom-changed', zoomCommandHandler)
      guest.off('blur', resetGestures)
      guest.off('before-mouse-event', onMouse)
    } catch {
      // The guest may already be destroyed.
    }
  }
}
