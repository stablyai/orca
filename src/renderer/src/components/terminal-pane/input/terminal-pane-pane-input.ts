import type { IDisposable } from '@xterm/xterm'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { UseTerminalPaneLifecycleDeps } from '../mounting/terminal-pane-lifecycle-types'
import {
  armTerminalImePendingCandidateKeyRelease,
  clearTerminalImePendingCandidateKeyRelease,
  createTerminalImePendingCandidateKeyReleases,
  shouldApplyTerminalImePendingCandidateKeyRelease
} from './ime/terminal-ime-candidate-key-release-guard'
import { installTerminalImeCompositionTracker } from './ime/terminal-ime-composition-tracker'
import { installTerminalImeComposerPlaceholderMask } from './ime/terminal-ime-composer-placeholder-mask'
import { createTerminalKittyOrphanKeyupGuard } from './keyboard/terminal-kitty-orphan-keyup-guard'
import { createTerminalWindowsAltGrDeadKeyGuard } from './keyboard/terminal-windows-altgr-dead-key'
import {
  encodeKittyUnidentifiedSpaceRelease,
  resolveKittyUnidentifiedSpacePress
} from './keyboard/terminal-kitty-unidentified-space'
import { installTerminalImeNativeTextForwarder } from './ime/terminal-ime-native-text-forwarder'
import { installTerminalIosHangulPreedit } from './ime/terminal-ios-hangul-preedit'
import { createTerminalIosHangulPreeditRenderer } from './ime/terminal-ios-hangul-preedit-overlay'
import { isCurrentPlatformIosWeb } from '@/app-shell/platform/ios-web-platform'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { resolveTerminalJisYenInput } from './keyboard/terminal-jis-yen-input'
import {
  isNonLatinControlChordKeyup,
  resolveNonLatinControlChordInput
} from './keyboard/terminal-non-latin-control-chord'
import {
  isKittyNumpadTextKeydown,
  shouldBypassXtermKeyboardEvent,
  shouldHandleTerminalInterruptKeyboardEvent,
  shouldPreventDefaultTerminalImeCandidateKey,
  shouldSuppressTerminalImeKeyboardEvent,
  shouldSuppressTerminalInterruptKeyup,
  shouldSuppressTerminalModifierKeyboardEvent,
  TERMINAL_INTERRUPT_INPUT,
  type XtermBypassEvent
} from './keyboard/xterm-bypass-policy'
import { useAppStore } from '@/store'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { markTerminalPinnedViewport } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import { syncTerminalScrollIntentSoon } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent-settle'

type PaneInputContext = {
  pane: Pick<ManagedPane, 'id' | 'terminal'>
  managerRef: React.RefObject<PaneManager | null>
  paneKittyKeyboardModesRef: UseTerminalPaneLifecycleDeps['paneKittyKeyboardModesRef']
  settingsRef: React.RefObject<Record<string, unknown> | null | undefined>
  imeCompositionDisposablesRef: React.RefObject<Map<number, IDisposable>>
  imeNativeTextForwarderDisposablesRef: React.RefObject<Map<number, IDisposable>>
}

export function installTerminalPaneInputHandling(context: PaneInputContext): void {
  const {
    pane,
    managerRef,
    paneKittyKeyboardModesRef,
    settingsRef,
    imeCompositionDisposablesRef,
    imeNativeTextForwarderDisposablesRef
  } = context
  let pendingTerminalInterruptKeyup = false
  let claimedNonLatinControlChordCode: string | null = null
  let claimedKittyUnidentifiedSpacePress = false
  const pendingTerminalImeCandidateKeyReleases = createTerminalImePendingCandidateKeyReleases()
  const isMac = navigator.userAgent.includes('Mac')
  // Desktop Linux (not Android/ChromeOS) and HarmonyOS PC ArkWeb, whose UA omits "Linux", both commit IME text as insertText.
  const usesLinuxImePolicy =
    !isMac &&
    ((navigator.userAgent.includes('Linux') && !/Android|CrOS/.test(navigator.userAgent)) ||
      isOpenHarmonyDesktopUserAgent(navigator.userAgent))
  // Android stays off the Linux policy (no fcitx candidate guards or native text forwarder) but shares its bare-229 commits.
  const isAndroid = /Android/.test(navigator.userAgent)
  const isIosWeb = isCurrentPlatformIosWeb()
  const imeCompositionTracker = installTerminalImeCompositionTracker(pane.terminal.element)
  const imeComposerPlaceholderMask = installTerminalImeComposerPlaceholderMask(pane.terminal)
  const iosHangulPreedit = isIosWeb
    ? installTerminalIosHangulPreedit({
        terminalElement: pane.terminal.element,
        isCompositionActive: () => imeCompositionTracker.isActive(),
        isScreenReaderMode: () => pane.terminal.options.screenReaderMode === true,
        sendInput: (data) => pane.terminal.input(data),
        renderPreedit: createTerminalIosHangulPreeditRenderer(pane.terminal)
      })
    : null
  const getKittyKeyboardFlags = (): number =>
    paneKittyKeyboardModesRef.current.get(pane.id)?.flags ?? 0
  imeCompositionDisposablesRef.current.set(pane.id, {
    dispose: () => {
      imeComposerPlaceholderMask.dispose()
      imeCompositionTracker.dispose()
      iosHangulPreedit?.dispose()
    }
  })
  // Why Linux too: fcitx4 commits a candidate pick as the Space/digit keydown's insertText (#28213).
  const imeNativeTextForwarder =
    (isMac || usesLinuxImePolicy) && !isIosWeb
      ? installTerminalImeNativeTextForwarder({
          terminalElement: pane.terminal.element,
          isComposing: () => imeCompositionTracker.isActive(),
          sendInput: (data) => pane.terminal.input(data),
          getKittyKeyboardFlags,
          // macOS only: Linux IBus commits every composed syllable as insertText, and none of it is rebuilt.
          subscribeToTerminalData: isMac ? (listener) => pane.terminal.onData(listener) : undefined
        })
      : { claimKeyEvent: () => false, dispose: () => undefined }
  imeNativeTextForwarderDisposablesRef.current.set(pane.id, imeNativeTextForwarder)

  const kittyOrphanKeyupGuard = createTerminalKittyOrphanKeyupGuard()
  const windowsAltGrDeadKeyGuard = createTerminalWindowsAltGrDeadKeyGuard(isWindowsUserAgent())

  const resolveXtermKeyEvent = (event: KeyboardEvent): boolean => {
    const now = Date.now()
    // Observe before any early return so the guard sees every chord and keypress.
    const followsWindowsAltGrDeadKey = windowsAltGrDeadKeyGuard.shouldBypassXterm(
      event,
      getKittyKeyboardFlags()
    )
    const pendingCandidateReleaseGuardActive = shouldApplyTerminalImePendingCandidateKeyRelease(
      event,
      pendingTerminalImeCandidateKeyReleases,
      now
    )
    const imeKeyboardOptions = {
      compositionActive: imeCompositionTracker.isActive(),
      candidateKeyGuardActive:
        imeCompositionTracker.isCandidateKeyGuardActive() || pendingCandidateReleaseGuardActive,
      pendingCandidateKeyReleaseActive: pendingCandidateReleaseGuardActive,
      isMac,
      isLinux: usesLinuxImePolicy,
      isAndroid
    }
    if (claimedKittyUnidentifiedSpacePress && event.code === 'Space') {
      if (event.type === 'keyup') {
        // Before IME suppression: a composing keyup still ends the press this handler reported.
        claimedKittyUnidentifiedSpacePress = false
        clearTerminalImePendingCandidateKeyRelease(pendingTerminalImeCandidateKeyReleases, event)
        const release = encodeKittyUnidentifiedSpaceRelease(event, getKittyKeyboardFlags())
        if (release) {
          pane.terminal.input(release)
        }
        return false
      }
      if (event.type === 'keydown' && !event.repeat) {
        // A fresh press proves the claimed keyup was missed.
        claimedKittyUnidentifiedSpacePress = false
      }
    }
    if (shouldSuppressTerminalImeKeyboardEvent(event, imeKeyboardOptions)) {
      clearTerminalImePendingCandidateKeyRelease(pendingTerminalImeCandidateKeyReleases, event)
      if (shouldPreventDefaultTerminalImeCandidateKey(event, imeKeyboardOptions)) {
        event.preventDefault()
        armTerminalImePendingCandidateKeyRelease(pendingTerminalImeCandidateKeyReleases, event, now)
      }
      return false
    }
    clearTerminalImePendingCandidateKeyRelease(pendingTerminalImeCandidateKeyReleases, event)
    if (pendingTerminalInterruptKeyup && shouldSuppressTerminalInterruptKeyup(event)) {
      pendingTerminalInterruptKeyup = false
      return false
    }
    if (
      shouldHandleTerminalInterruptKeyboardEvent(event, {
        isMac,
        hasSelection: pane.terminal.hasSelection()
      })
    ) {
      if (event.type === 'keydown') {
        pendingTerminalInterruptKeyup = true
        pane.terminal.input(TERMINAL_INTERRUPT_INPUT)
      } else {
        pendingTerminalInterruptKeyup = false
      }
      return false
    }
    if (isNonLatinControlChordKeyup(event, claimedNonLatinControlChordCode)) {
      claimedNonLatinControlChordCode = null
      return false
    }
    const nonLatinControlChord = resolveNonLatinControlChordInput(event)
    if (nonLatinControlChord) {
      claimedNonLatinControlChordCode = event.code
      pane.terminal.input(nonLatinControlChord)
      return false
    }
    if (shouldSuppressTerminalModifierKeyboardEvent(event)) {
      // xterm skips updateCursorStyle when customKeyEventHandler suppresses a modifier-only keyup.
      if (event.type === 'keyup' && !event.altKey) {
        pane.terminal.element?.classList.remove('column-select')
      }
      return false
    }
    const jisYenInput = resolveTerminalJisYenInput(event, {
      enabled: settingsRef.current?.terminalJISYenToBackslash === true,
      isMac
    })
    if (jisYenInput) {
      if (jisYenInput.type === 'input') {
        pane.terminal.input(jisYenInput.data)
      }
      return false
    }
    if (
      event.type === 'keydown' &&
      event.shiftKey &&
      pane.terminal.buffer.active.type !== 'alternate' &&
      getKittyKeyboardFlags() === 0
    ) {
      const shouldSyncCurrentTerminal = (): boolean =>
        managerRef.current?.getPanes().some((candidate) => candidate.terminal === pane.terminal) ===
        true
      // Only Shift+PageUp/Down trigger xterm's built-in scroll; bare Home/End/PageUp/Down send escape bytes.
      if (event.key === 'PageUp') {
        markTerminalPinnedViewport(pane.terminal)
        syncTerminalScrollIntentSoon(pane.terminal, {
          preservePinnedAtBottom: true,
          shouldSync: shouldSyncCurrentTerminal
        })
      } else if (event.key === 'PageDown') {
        syncTerminalScrollIntentSoon(pane.terminal, { shouldSync: shouldSyncCurrentTerminal })
      }
    }
    if (imeNativeTextForwarder.claimKeyEvent(event)) {
      return false
    }
    if (followsWindowsAltGrDeadKey) {
      // Chromium's keypress path delivers the composed text (`~/`, `ã`) to xterm.
      return false
    }
    const kittyKeyboardFlags = getKittyKeyboardFlags()
    const shouldBypass = shouldBypassXtermKeyboardEvent(event, {
      isMac,
      isIosWeb,
      hasSelection: pane.terminal.hasSelection(),
      kittyKeyboardFlags,
      matchesPasteBinding: matchesTerminalPasteBinding
    })
    if (shouldBypass) {
      return false
    }
    const unidentifiedSpacePress = resolveKittyUnidentifiedSpacePress(event, kittyKeyboardFlags)
    if (unidentifiedSpacePress) {
      claimedKittyUnidentifiedSpacePress = true
      pane.terminal.input(unidentifiedSpacePress)
      return false
    }
    return true
  }

  pane.terminal.attachCustomKeyEventHandler((event) => {
    const reachesXterm = resolveXtermKeyEvent(event)
    const kittyKeyboardFlags = getKittyKeyboardFlags()
    return (
      kittyOrphanKeyupGuard.filter(event, reachesXterm, kittyKeyboardFlags) &&
      // After the guard, which must record the press: its keyup still owes a release report.
      !isKittyNumpadTextKeydown(event, kittyKeyboardFlags)
    )
  })
}

function matchesTerminalPasteBinding(event: XtermBypassEvent): boolean {
  return keybindingMatchesAction(
    'terminal.paste',
    event,
    getShortcutPlatform(),
    useAppStore.getState().keybindings
  )
}

function isOpenHarmonyDesktopUserAgent(userAgent: string): boolean {
  // Scoped to ArkWeb PC UAs, the only HarmonyOS device type whose IME commit trace (#36015) was recorded.
  return /\(PC;[^)]*\bOpenHarmony\b/i.test(userAgent)
}
