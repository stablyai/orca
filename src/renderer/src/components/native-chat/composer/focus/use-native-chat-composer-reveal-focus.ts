import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { focusNativeChatPromptCard } from '../../prompts/use-native-chat-prompt-card-focus'
import { shouldPreserveEditableFocus } from '@/lib/text-input/focus/editable-focus-preservation'
import { scheduleNextFrame } from '@/components/terminal-pane/input/ime/terminal-ime-input-context-refresh'
import { getOverlayFocusOwners } from '@/lib/overlay-interaction/overlay-focus-ownership'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import { registerNativeChatPane } from './native-chat-composer-mount'
import {
  activitySurfaceRevealGeneration,
  activitySurfaceRevealReady,
  getActivitySurfaceReveal,
  registerActivitySurfaceReadiness
} from '@/lib/workspace/activation/activity-surface-reveal'
import {
  type ComposerFocusText,
  getNativeChatComposerFocusRequestGeneration,
  registerNativeChatComposerReclaim
} from './native-chat-composer-focus-intent'

/** Focus attempts per reveal, including recovery from delayed programmatic restoration. */
const REVEAL_FOCUS_FRAMES = 6
const mountedComposers = new Set<RefObject<NativeChatComposerHandle | null>>()

export type NativeChatComposerRevealFocusArgs = {
  /** The tab whose activation re-runs the claim (the terminal tab for a chat view over a TUI). */
  tabId: string
  worktreeId?: string
  rootRef: RefObject<HTMLElement | null>
  composerRef: RefObject<NativeChatComposerHandle | null>
  isVisible: boolean
  /** This pane's split group is the focused one; false keeps a revealed sibling from fighting. */
  isFocusedGroup: boolean
  /** A composer is mounted and enabled — false while a prompt/question card owns the region. */
  composerReady: boolean
  /** A mounted prompt, install card, or final error can receive the handoff without an editor. */
  surfaceReady?: boolean
  scheduleFrame?: (callback: () => void) => void
}

/** Retained panes do not remount; claim focus on reveal edges instead. */
export function useNativeChatComposerRevealFocus({
  tabId,
  worktreeId,
  rootRef,
  composerRef,
  isVisible,
  isFocusedGroup,
  composerReady,
  surfaceReady = false,
  scheduleFrame = scheduleNextFrame
}: NativeChatComposerRevealFocusArgs): void {
  const revealed = isVisible && isFocusedGroup
  useLayoutEffect(() => {
    if (composerReady || surfaceReady) {
      return registerNativeChatPane(
        tabId,
        () => surfaceReady || composerRef.current?.acceptsText() === true
      )
    }
    return undefined
  }, [composerReady, composerRef, surfaceReady, tabId])
  const claimedRef = useRef(false)
  // An explicit tab activation takes focus from inside the pane too, short of a text field.
  const explicitRef = useRef(false)
  const sourceOverlaysRef = useRef<readonly HTMLElement[]>([])
  const reclaimIntentRef = useRef<{ signal?: AbortSignal; generation: number } | null>(null)
  // A composer appearing after this prompt earns its own default focus claim.
  const readyWithoutComposerRef = useRef<number | undefined>(undefined)
  const [reclaimCount, setReclaimCount] = useState(0)
  const currentReclaim = useCallback(() => {
    const intent = reclaimIntentRef.current
    return intent?.generation === getNativeChatComposerFocusRequestGeneration() ? intent : null
  }, [])
  const settleComposerFocus = useCallback((): void => {
    claimedRef.current = true
    explicitRef.current = false
    sourceOverlaysRef.current = []
    reclaimIntentRef.current = null
  }, [])

  // A reused chat slot drops the old claim before registering the next tab's reclaim.
  useLayoutEffect(
    () => () => {
      claimedRef.current = false
      explicitRef.current = false
      sourceOverlaysRef.current = []
      reclaimIntentRef.current = null
      readyWithoutComposerRef.current = undefined
    },
    [tabId]
  )

  useLayoutEffect(() => {
    mountedComposers.add(composerRef)
    return () => {
      mountedComposers.delete(composerRef)
    }
  }, [composerRef])

  useLayoutEffect(() => {
    if (!revealed || (!composerReady && !surfaceReady)) {
      return
    }
    const reclaim = (
      onlyIfFocusUnclaimed = false,
      sourceOverlays: readonly HTMLElement[] = [],
      text?: ComposerFocusText,
      signal?: AbortSignal
    ): void => {
      if (signal?.aborted) {
        return
      }
      if (text && 'append' in text) {
        composerRef.current?.appendText(text.append, { glow: true })
      } else if (text?.revealDraft) {
        composerRef.current?.focus({ caretAtEnd: true, glow: true })
      }
      if (getOverlayFocusOwners(rootRef.current ?? undefined).length > 0) {
        claimedRef.current = true
        explicitRef.current = false
        setReclaimCount((count) => count + 1)
        return
      }
      if (!composerReady) {
        const root = rootRef.current
        const active = root?.ownerDocument.activeElement ?? null
        if (
          root &&
          (!onlyIfFocusUnclaimed || active === root.ownerDocument.body) &&
          !shouldPreserveEditableFocus(active)
        ) {
          if (!focusNativeChatPromptCard(root, null)) {
            root.focus({ preventScroll: true })
          }
        }
        return
      }
      if (onlyIfFocusUnclaimed) {
        const root = rootRef.current
        const active = root?.ownerDocument.activeElement
        if (root && (active === null || active === root.ownerDocument.body)) {
          composerRef.current?.focus()
        }
        return
      }
      claimedRef.current = false
      explicitRef.current = true
      sourceOverlaysRef.current = sourceOverlays
      reclaimIntentRef.current = {
        signal,
        generation: getNativeChatComposerFocusRequestGeneration()
      }
      const active = rootRef.current?.ownerDocument.activeElement ?? null
      const siblingComposer = [...mountedComposers].some(
        (ownerRef) => ownerRef !== composerRef && ownerRef.current?.contains(active)
      )
      if (
        (!shouldPreserveEditableFocus(active) ||
          siblingComposer ||
          sourceOverlays.some((overlay) => overlay.contains(active))) &&
        composerRef.current?.focus()
      ) {
        explicitRef.current = false
      }
      setReclaimCount((count) => count + 1)
    }
    return registerNativeChatComposerReclaim(tabId, reclaim, rootRef.current)
  }, [composerReady, composerRef, revealed, rootRef, surfaceReady, tabId])

  useEffect(() => {
    if (!revealed || (!composerReady && !surfaceReady)) {
      readyWithoutComposerRef.current = undefined
      return undefined
    }
    const surface = rootRef.current?.closest('[data-floating-terminal-panel]') ? 'floating' : 'main'
    const settleReveal = (): void => {
      const generation = activitySurfaceRevealGeneration(surface)
      if (!composerReady) {
        readyWithoutComposerRef.current = generation
        return
      }
      const intent = currentReclaim()
      if (readyWithoutComposerRef.current !== generation && (!intent || intent.signal?.aborted)) {
        settleComposerFocus()
      }
    }
    const reveal = getActivitySurfaceReveal(surface, tabId, worktreeId)
    if (reveal) {
      settleReveal()
      activitySurfaceRevealReady(reveal)
    }
    return registerActivitySurfaceReadiness(surface, tabId, worktreeId, settleReveal)
  }, [
    composerReady,
    currentReclaim,
    revealed,
    rootRef,
    settleComposerFocus,
    surfaceReady,
    tabId,
    worktreeId
  ])

  useEffect(() => {
    if (!revealed || !composerReady) {
      claimedRef.current = false
      explicitRef.current = false
      sourceOverlaysRef.current = []
      reclaimIntentRef.current = null
      return
    }
    const surface = rootRef.current?.closest('[data-floating-terminal-panel]') ? 'floating' : 'main'
    const reveal = getActivitySurfaceReveal(surface, tabId, worktreeId)
    if (claimedRef.current) {
      return
    }
    let cancelled = false
    let userInteracted = false
    let attempts = 0
    const requestGeneration = getNativeChatComposerFocusRequestGeneration()
    const intent = currentReclaim()
    const focusSignal = intent?.signal
    const revealGeneration = activitySurfaceRevealGeneration(surface)
    if (
      reveal &&
      readyWithoutComposerRef.current !== revealGeneration &&
      (!intent || focusSignal?.aborted)
    ) {
      settleComposerFocus()
      return
    }
    const ownerDocument = rootRef.current?.ownerDocument
    const cancelForPointer = (): void => {
      userInteracted = true
    }
    const cancelForFocusNavigation = (event: KeyboardEvent): void => {
      if (event.key === 'Tab') {
        userInteracted = true
      }
    }
    const stopWatchingUserIntent = (): void => {
      ownerDocument?.removeEventListener('pointerdown', cancelForPointer, true)
      ownerDocument?.removeEventListener('keydown', cancelForFocusNavigation, true)
    }
    const finish = (): void => {
      settleComposerFocus()
      stopWatchingUserIntent()
    }
    ownerDocument?.addEventListener('pointerdown', cancelForPointer, true)
    ownerDocument?.addEventListener('keydown', cancelForFocusNavigation, true)
    const claim = (): void => {
      if (cancelled) {
        return
      }
      if (requestGeneration !== getNativeChatComposerFocusRequestGeneration()) {
        stopWatchingUserIntent()
        return
      }
      if (
        userInteracted ||
        focusSignal?.aborted ||
        (!intent && revealGeneration !== activitySurfaceRevealGeneration(surface)) ||
        getOverlayFocusOwners(rootRef.current ?? undefined).length > 0
      ) {
        finish()
        return
      }
      const active = rootRef.current?.ownerDocument.activeElement ?? null
      // Inside focus ends the claim unless a hidden/inert collapsed card is about to lose it.
      if (
        !explicitRef.current &&
        rootRef.current?.contains(active) === true &&
        !active?.closest('[hidden], [inert]')
      ) {
        finish()
        return
      }
      // Preserve live text edits such as the next workspace name or find query behind the revealed pane.
      const editingSiblingComposer =
        explicitRef.current &&
        rootRef.current?.contains(active) !== true &&
        [...mountedComposers].some((ownerRef) => ownerRef.current?.contains(active))
      const editingSourceOverlay =
        explicitRef.current && sourceOverlaysRef.current.some((overlay) => overlay.contains(active))
      if (shouldPreserveEditableFocus(active) && !editingSiblingComposer && !editingSourceOverlay) {
        finish()
        return
      }
      composerRef.current?.focus()
      if (requestGeneration !== getNativeChatComposerFocusRequestGeneration()) {
        stopWatchingUserIntent()
        return
      }
      attempts += 1
      if (attempts < REVEAL_FOCUS_FRAMES) {
        scheduleFrame(claim)
        return
      }
      finish()
    }
    // Claim on a frame after Radix’s setTimeout(0) trigger restoration, which beats same-tick focus.
    scheduleFrame(claim)
    return () => {
      cancelled = true
      stopWatchingUserIntent()
    }
  }, [
    composerReady,
    composerRef,
    currentReclaim,
    reclaimCount,
    revealed,
    rootRef,
    scheduleFrame,
    settleComposerFocus,
    tabId,
    worktreeId
  ])
}
