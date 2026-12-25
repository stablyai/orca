import type { Terminal } from '@xterm/xterm'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { executeTerminalPastePlan } from '@/components/terminal-pane/input/paste/terminal-paste-executor'
import { planTerminalPasteWithYield } from '@/components/terminal-pane/input/paste/terminal-paste-coordinator'
import { resolveTerminalPasteRuntime } from '@/components/terminal-pane/input/paste/terminal-paste-runtime'
import {
  beginTerminalPaste,
  pasteWaitsOutsideTheApp,
  writePasteAheadOfHeldTyping,
  type TerminalPasteTurn
} from '@/components/terminal-pane/input/paste/terminal-typing-behind-paste'
import { isClipboardUnresponsiveError } from '../../../../../shared/clipboard/clipboard-text'
import { TERMINAL_PASTE_MAX_BYTES } from '@/components/terminal-pane/input/paste/terminal-paste-limits'
import { pasteTerminalText } from '@/components/terminal-pane/input/paste/terminal-bracketed-paste'
import { isTerminalPanePasteFocusCurrent } from '@/components/terminal-pane/input/paste/terminal-paste-target-state'
import type { DashboardCardTerminalInput } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'

export type PreviewTerminalPasteSource = 'keyboard' | 'app-menu' | 'right-click'

/** Stream bounded paste chunks through the pane coordinator, rechecking focus ownership between chunks. */
export function createPreviewClipboardPaster(deps: {
  /** Names the session for paste planning; a remote-runtime pty id routes as remote. */
  ptyId: string
  /** Where pasted bytes go when they bypass xterm, e.g. a bracketed paste's closing marker. */
  writeInput: (data: string) => boolean | Promise<boolean>
  container: HTMLElement
  getTerminal: () => Terminal | null
  getTerminalInput: () => DashboardCardTerminalInput | null
  isDisposed: () => boolean
}): (activeElementAtDispatch: Element | null, source: PreviewTerminalPasteSource) => Promise<void> {
  const pasteInTurn = async (
    activeElementAtDispatch: Element | null,
    source: PreviewTerminalPasteSource,
    turn: TerminalPasteTurn
  ): Promise<void> => {
    let text: string
    try {
      text = await window.api.ui.readClipboardText({
        maxBytes: TERMINAL_PASTE_MAX_BYTES,
        settleFirst: true
      })
    } catch (error) {
      if (isClipboardUnresponsiveError(error)) {
        turn.drop()
      }
      return
    }
    const pasteTerminal = deps.getTerminal()
    if (!(await turn.ready()) || !pasteTerminal || !text) {
      return
    }
    const isFocusCurrent = (): boolean =>
      activeElementAtDispatch !== null &&
      isTerminalPanePasteFocusCurrent({
        requireSameFocusedElement: true,
        activeElementAtDispatch,
        paneContainer: deps.container
      })
    // Moving on during a slow clipboard read must not cost the paste its own terminal.
    const movedOnDuringRead =
      pasteWaitsOutsideTheApp() && activeElementAtDispatch !== null && !isFocusCurrent()
    const targetIsCurrent = (): boolean =>
      !deps.isDisposed() &&
      deps.getTerminal() === pasteTerminal &&
      (movedOnDuringRead || isFocusCurrent())
    if (!targetIsCurrent()) {
      turn.drop()
      return
    }
    const terminalInput = deps.getTerminalInput()
    const platform = terminalInput?.hostPlatform ?? getShortcutPlatform()
    const plan = await planTerminalPasteWithYield({
      text,
      source,
      target: {
        kind: 'terminal',
        paneId: 0,
        leafId: deps.ptyId,
        ptyId: deps.ptyId,
        runtime: resolveTerminalPasteRuntime({ platform, ptyId: deps.ptyId })
      },
      forceBracketedPasteForMultiline: terminalInput?.forceBracketedMultilineTextPaste,
      windowsInputRecordNewline: terminalInput?.windowsInputRecordPasteNewline,
      terminalBracketedPasteMode: pasteTerminal.modes.bracketedPasteMode
    })
    const result = await executeTerminalPastePlan(plan, {
      pasteText: (text, options) =>
        writePasteAheadOfHeldTyping(pasteTerminal, () =>
          pasteTerminalText(pasteTerminal, text, options)
        ),
      writePty: (data) => {
        // Chunked pastes skip xterm's onData; they still hold atlas rebuilds like typing.
        noteTerminalWebglAtlasTyping()
        return deps.writeInput(data)
      },
      isTargetCurrent: targetIsCurrent,
      // Why: if focus changes mid-bracketed paste, the closing marker must still reach the live PTY.
      canContinue: () => true
    })
    if (result.status !== 'pasted') {
      turn.drop()
    }
  }
  return async (activeElementAtDispatch, source) => {
    const terminal = deps.getTerminal()
    if (!terminal) {
      return
    }
    const turn = beginTerminalPaste(terminal)
    try {
      await pasteInTurn(activeElementAtDispatch, source, turn)
    } finally {
      turn.end()
    }
  }
}
