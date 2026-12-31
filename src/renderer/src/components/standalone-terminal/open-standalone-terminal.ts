/** Reuse pane Unicode/link/IME/shortcut and kitty policy outside panes; callers own transport and parse-completion backpressure. */
import { Terminal, type ITerminalInitOnlyOptions, type ITerminalOptions } from '@xterm/xterm'
import '@/components/terminal-pane/terminal-styles'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { DashboardCardTerminalInput } from '#shared/agent-status/presentation/dashboard-snapshot'
import type { TerminalKittyKeyboardModeTracker } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { subscribeTranslationScope, translate } from '@/i18n/i18n'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store/index'
import type { MacOptionAsAlt } from '@/components/terminal-pane/input/keyboard/terminal-option-shortcut-policy'
import { subscribeToTerminalUserInput } from '@/components/terminal-pane/input/terminal-user-input-signal'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import { installTerminalNativeCopyGutterTrim } from '@/components/terminal-pane/clipboard/terminal-native-copy-gutter'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import type { PreviewTerminalLinkHandlers } from './rendering/preview-terminal-links'
import { installPreviewTerminalCompatibility } from './rendering/preview-terminal-compatibility'
import { createPreviewClipboardPaster } from './input/preview-terminal-paste'
import { installPreviewImeBridge } from './input/preview-terminal-ime-bridge'
import { installPreviewTerminalKeyHandler } from './input/preview-terminal-key-handler'
import { installPreviewTerminalAppMenuClipboard } from './input/preview-terminal-app-menu-clipboard'
import { installPreviewTerminalRightClickPaste } from './input/preview-terminal-right-click-paste'

type StandaloneTerminalArgs = {
  container: HTMLElement
  options: ITerminalOptions & ITerminalInitOnlyOptions
  /** Owned by the caller so it can outlive a terminal the caller recreates. */
  kittyKeyboardModes: TerminalKittyKeyboardModeTracker
  /** Names the session for paste planning; a remote-runtime pty id routes as remote. */
  sessionKey: string
  /** The user's keystrokes and pastes, plus xterm's replies to output when `answersQueries`. */
  sendInput: (data: string) => boolean | Promise<boolean>
  onShortcut?: (key: string, domEvent: KeyboardEvent) => void
  writePasteChunk?: (data: string) => boolean | Promise<boolean>
  /** Only the session’s sole emulator answers terminal queries; mirrors leave replies to the real pane. */
  answersQueries: boolean
  getSettings: () => GlobalSettings | null
  getMacOptionAsAlt: () => MacOptionAsAlt
  getTerminalInput: () => DashboardCardTerminalInput | null
  linkHandlers?: PreviewTerminalLinkHandlers
  requestClose?: () => void
}

export type StandaloneTerminal = {
  terminal: Terminal
  /** Scan live kitty pushes or apply replay idempotently; onDone releases backpressure on parse or discard. */
  write: (chunk: string, options: { live: boolean; onDone?: (discarded?: true) => void }) => void
  dispose: () => void
}

function syncStandaloneTerminalPromptLabel(terminal?: Terminal): void {
  const promptLabel = translate('terminal.inputAriaLabel', 'Terminal input')
  if (Terminal.strings) {
    Terminal.strings.promptLabel = promptLabel
  }
  terminal?.textarea?.setAttribute('aria-label', promptLabel)
}

/** Null when xterm can't open in the container. */
export function openStandaloneTerminal(args: StandaloneTerminalArgs): StandaloneTerminal | null {
  const { container, kittyKeyboardModes } = args
  syncStandaloneTerminalPromptLabel()
  const terminal = new Terminal(args.options)
  try {
    terminal.open(container)
  } catch {
    terminal.dispose()
    return null
  }
  let disposed = false
  let replayDepth = 0

  const disposeCompatibility = installPreviewTerminalCompatibility(terminal, {
    getSettings: args.getSettings,
    ...(args.linkHandlers ? { linkHandlers: args.linkHandlers } : {})
  })
  const disposeNativeCopyGutterTrim = installTerminalNativeCopyGutterTrim(terminal).dispose

  let pendingUserInputSignals = 0
  const userInputDisposable = subscribeToTerminalUserInput(terminal, () => {
    pendingUserInputSignals = Math.min(32, pendingUserInputSignals + 1)
  })
  terminal.onData((data) => {
    const signaledUserInput = pendingUserInputSignals > 0
    if (signaledUserInput) {
      pendingUserInputSignals--
      // Typing here holds atlas rebuilds of the pane terminals mounted behind this view.
      noteTerminalWebglAtlasTyping()
    }
    // Why: core's signal distinguishes real input from parser replies, so typing survives live replay without forwarding synthetic CPR/DA bytes.
    if (!args.answersQueries && (userInputDisposable ? !signaledUserInput : replayDepth > 0)) {
      return
    }
    void args.sendInput(data)
  })

  // Why a live getter: kitty state can change between keydown and commit.
  const imeBridge = installPreviewImeBridge(terminal, {
    getKittyKeyboardFlags: () => kittyKeyboardModes.flags
  })
  const pasteClipboardText = createPreviewClipboardPaster({
    ptyId: args.sessionKey,
    writeInput: args.writePasteChunk ?? args.sendInput,
    container,
    getTerminal: () => (disposed ? null : terminal),
    getTerminalInput: args.getTerminalInput,
    isDisposed: () => disposed
  })
  const disposeKeyHandler = installPreviewTerminalKeyHandler({
    terminal,
    claimImeKeyEvent: (event) => imeBridge?.claimKeyEvent(event) ?? false,
    pasteClipboardText: (activeElement, source) => void pasteClipboardText(activeElement, source),
    // Why: route through terminal.input so the chord's bytes carry core's user-input signal, like typed keys.
    sendInput: (data, keydown) => {
      if (keydown) {
        args.onShortcut?.(data, keydown)
      }
      terminal.input(data)
    },
    requestClose: args.requestClose,
    getShortcutContext: () => ({
      clientPlatform: getShortcutPlatform(),
      macOptionAsAlt: args.getMacOptionAsAlt(),
      keybindings: useAppStore.getState().keybindings,
      terminalInput: args.getTerminalInput(),
      getKittyKeyboardFlags: () => kittyKeyboardModes.flags,
      terminalShortcutPolicy: args.getSettings()?.terminalShortcutPolicy
    })
  })
  const disposeAppMenuClipboard = installPreviewTerminalAppMenuClipboard({
    container,
    getTerminal: () => (disposed ? null : terminal),
    pasteClipboardText: (activeElement, source) => void pasteClipboardText(activeElement, source)
  })
  const disposeRightClickPaste = installPreviewTerminalRightClickPaste({
    container,
    getTerminal: () => (disposed ? null : terminal),
    // Same default as the pane: Windows users expect terminal-style right-click.
    isRightClickToPasteEnabled: () =>
      args.getSettings()?.terminalRightClickToPaste ?? isWindowsUserAgent(),
    pasteClipboardText: (activeElement, source) => void pasteClipboardText(activeElement, source)
  })
  const disposePromptLabelSync = subscribeTranslationScope(() => {
    if (!disposed) {
      syncStandaloneTerminalPromptLabel(terminal)
    }
  })

  return {
    terminal,
    write: (chunk, { live, onDone }) => {
      // Snapshots redeliver one-time kitty pushes; replay must use idempotent sets rather than push twice.
      if (live) {
        kittyKeyboardModes.scan(chunk)
      } else {
        kittyKeyboardModes.scanReplay(chunk)
      }
      replayDepth++
      let settled = false
      const finish = (discarded?: true): void => {
        if (!settled) {
          settled = true
          replayDepth--
          onDone?.(discarded)
        }
      }
      const parsed = (): void => finish()
      parsed.onWriteFailure = () => finish(true)
      try {
        if (chunk.length === 0) {
          writeXtermParseBarrier(terminal, parsed)
        } else {
          terminal.write(chunk, parsed)
        }
      } catch (error) {
        finish(true)
        throw error
      }
    },
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      disposePromptLabelSync()
      userInputDisposable?.dispose()
      imeBridge?.dispose()
      disposeCompatibility()
      disposeKeyHandler()
      disposeNativeCopyGutterTrim()
      disposeAppMenuClipboard()
      disposeRightClickPaste()
      terminal.dispose()
    }
  }
}
