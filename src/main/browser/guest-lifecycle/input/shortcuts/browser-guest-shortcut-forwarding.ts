import {
  hasAgentShortcutContexts,
  rendererKeybindings
} from '../../../../window/renderer-focus-mirror'
import { textInputOwnsComposition } from '#shared/keybindings/text-input-shortcut-policy'
import { isAgentInjectingInput } from '../../../cdp/input/agent-input-injection'
import {
  isRecentTabSwitcherCommitRelease,
  matchesRecentTabSwitcherChord,
  nativeZoomCommandMatchesKeybindings,
  resolveWindowShortcutAction
} from '#shared/keybindings/window-shortcut-policy'
import type { KeybindingActionId, KeybindingOverrides } from '#shared/keybindings/types'
import type { BrowserPageZoomDirection } from '#shared/browser/site-settings/browser-page-zoom'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '#shared/keybindings/modifier-double-tap-detector'
import type { ResolveRenderer } from '../../browser-guest-renderer-target'
import { consumeRecentGuestWheelZoom } from '../browser-guest-wheel-zoom'
import { GuestShortcutSequence } from './browser-guest-shortcut-sequence'
import {
  forwardGuestSequenceAction,
  forwardGuestShortcutInput,
  type GuestShortcutForwardContext,
  type GuestShortcutInput,
  type IsMobileEmulatorEnabled,
  type ShouldForwardDictationShortcut
} from './browser-guest-shortcut-dispatch'

function createGuestSequenceForwarder(currentContext: () => GuestShortcutForwardContext | null) {
  const sequence = new GuestShortcutSequence(process.platform)
  let owner: { browserTabId: string; renderer: Electron.WebContents } | null = null

  const reset = (): void => {
    const clear = sequence.reset()
    if (owner && !owner.renderer.isDestroyed()) {
      owner.renderer.ipc.removeListener('ui:finishGuestShortcutSequence', onHint)
      if (clear) {
        owner.renderer.send('ui:guestShortcutSequence', clear)
      }
    }
    owner = null
  }

  const isCurrentOwner = (ctx: GuestShortcutForwardContext | null): boolean =>
    !!owner &&
    !!ctx &&
    owner.browserTabId === ctx.browserTabId &&
    owner.renderer === ctx.resolveRenderer(owner.browserTabId)

  const finish = (ctx: GuestShortcutForwardContext, actionId?: KeybindingActionId): void => {
    const renderer = owner?.renderer
    reset()
    if (renderer && !renderer.isDestroyed() && actionId) {
      forwardGuestSequenceAction(ctx, renderer, actionId)
    }
  }

  function onHint(
    event: Electron.IpcMainEvent,
    token: number,
    actionId?: KeybindingActionId
  ): void {
    if (!owner || event.senderFrame !== owner.renderer.mainFrame) {
      return
    }
    const ctx = currentContext()
    if (!ctx || !isCurrentOwner(ctx)) {
      reset()
      return
    }
    const result = sequence.resolveHint(ctx, token, actionId)
    if (result.type !== 'pass') {
      finish(ctx, result.type === 'matched' ? result.actionId : undefined)
    }
  }

  const handle = (
    ctx: GuestShortcutForwardContext | null,
    event: Electron.Event,
    input: Electron.Input,
    keybindings: KeybindingOverrides | undefined
  ): boolean => {
    if (owner && !isCurrentOwner(ctx)) {
      reset()
    }
    if (!ctx || input.type !== 'keyDown') {
      return false
    }
    const result = sequence.step(ctx, input, keybindings)
    if (result.type === 'pass') {
      return false
    }
    if (result.type === 'text') {
      reset()
      return true
    }
    if (result.type === 'pending' && !owner) {
      const renderer = ctx.resolveRenderer(ctx.browserTabId)
      if (!renderer) {
        reset()
        return true
      }
      owner = { browserTabId: ctx.browserTabId, renderer }
      renderer.ipc.on('ui:finishGuestShortcutSequence', onHint)
    }
    event.preventDefault()
    if (result.type === 'pending') {
      owner?.renderer.send('ui:guestShortcutSequence', result)
    } else if (result.type === 'matched' || result.type === 'cancelled') {
      finish(ctx, result.type === 'matched' ? result.actionId : undefined)
    }
    return true
  }

  return { handle, reset }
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

  const makeForwardContext = (browserTabId: string): GuestShortcutForwardContext => ({
    browserTabId,
    resolveRenderer,
    isLocalRenderer,
    shouldForwardDictationShortcut,
    isMobileEmulatorEnabled,
    getKeybindings: () => {
      const overrides = getKeybindings?.()
      return hasAgentShortcutContexts()
        ? rendererKeybindings(
            resolveRenderer(browserTabId),
            overrides,
            resolveWorktreeId?.(browserTabId)
          )
        : overrides
    },
    getFloatingWorkspaceShortcutsActive,
    resolveWorktreeId,
    resolveWorkspaceId,
    forwardBrowserPageZoom: (direction: BrowserPageZoomDirection) => {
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

  const sequences = createGuestSequenceForwarder(currentContext)
  const resetGestures = (): void => {
    doubleTapDetector.reset()
    sequences.reset()
  }
  const onMouse = (_event: Electron.Event, input: Electron.MouseInputEvent): void => {
    if (input.type === 'mouseDown') {
      resetGestures()
    }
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
    const keybindings = forwardContext?.getKeybindings?.()
    if (sequences.handle(forwardContext, event, input, keybindings)) {
      doubleTapDetector.reset()
      return
    }
    if (!forwardContext) {
      return
    }
    const { browserTabId } = forwardContext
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
    const ctx = currentContext()
    if (ctx) {
      event.preventDefault()
      ctx.forwardBrowserPageZoom(zoomDirection)
    }
  }

  guest.on('before-input-event', handler)
  guest.on('zoom-changed', zoomCommandHandler)
  guest.on('blur', resetGestures)
  guest.on('destroyed', resetGestures)
  guest.on('before-mouse-event', onMouse)
  return () => {
    resetGestures()
    try {
      guest.off('before-input-event', handler)
      guest.off('zoom-changed', zoomCommandHandler)
      guest.off('blur', resetGestures)
      guest.off('destroyed', resetGestures)
      guest.off('before-mouse-event', onMouse)
    } catch {
      // The guest may already be destroyed.
    }
  }
}
