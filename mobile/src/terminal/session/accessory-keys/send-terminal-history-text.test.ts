import { describe, expect, it, vi } from 'vitest'
import type { TerminalModes } from '../../webview/terminal-webview-contract'
import {
  formatTerminalHistoryPreviewText,
  hasTrailingTerminalHistoryLineBreak,
  isActiveTerminalBracketedPaste,
  sendTerminalHistoryText,
  type TerminalHistorySendController
} from './send-terminal-history-text'

function makeModes(bracketedPasteMode: boolean): TerminalModes {
  return {
    bracketedPasteMode,
    altScreen: false,
    mouseTrackingMode: 'none',
    sgrMouseMode: false,
    sgrMousePixelsMode: false,
    applicationCursorKeysMode: false,
    kittyKeyboardFlags: 0,
    modifyOtherKeys: 0
  }
}

function makeController({
  bracketedPasteMode,
  canSend = true,
  activeHandle = 'term-1'
}: {
  bracketedPasteMode: boolean | 'unknown'
  canSend?: boolean
  activeHandle?: string | null
}) {
  const modes = new Map<string, TerminalModes>()
  if (activeHandle !== null && bracketedPasteMode !== 'unknown') {
    modes.set(activeHandle, makeModes(bracketedPasteMode))
  }
  const pasted: string[] = []
  const toasts: Parameters<TerminalHistorySendController['feedback']['showToast']>[0][] = []
  const controller: TerminalHistorySendController = {
    tabState: { activeHandle },
    liveInput: { canSend },
    streams: { ptyModesRef: { current: modes } },
    attachments: {
      handlePaste: vi.fn<TerminalHistorySendController['attachments']['handlePaste']>(
        async (text?: string) => {
          if (text !== undefined) {
            pasted.push(text)
          }
        }
      )
    },
    feedback: {
      showToast: vi.fn<TerminalHistorySendController['feedback']['showToast']>((toast) => {
        toasts.push(toast)
        return true
      })
    }
  }
  return { controller, modes, pasted, toasts }
}

describe('sendTerminalHistoryText', () => {
  it.each([
    ['LF multiline', 'echo a\necho b\necho c'],
    ['CRLF multiline', 'echo a\r\necho b'],
    ['bare CR multiline', 'echo a\recho b'],
    ['leading newline', '\necho a'],
    ['trailing LF', 'rm -rf /\n'],
    ['trailing CRLF', 'rm -rf /\r\n'],
    ['trailing CR', 'rm -rf /\r']
  ])('blocks unconfirmed %s when bracketed paste is false or unknown', (_label, text) => {
    for (const mode of [false, 'unknown'] as const) {
      const { controller, pasted, toasts } = makeController({ bracketedPasteMode: mode })
      expect(isActiveTerminalBracketedPaste(controller)).toBe(false)
      expect(sendTerminalHistoryText(controller, text)).toBe(false)
      expect(pasted).toEqual([])
      expect(toasts).toHaveLength(1)
    }
  })

  it('allows unbracketed multiline text only when confirmed for the active terminal handle', () => {
    for (const mode of [false, 'unknown'] as const) {
      const { controller, pasted, toasts } = makeController({
        bracketedPasteMode: mode,
        activeHandle: 'term-1'
      })
      // Confirmation for a different handle is rejected.
      expect(
        sendTerminalHistoryText(controller, 'echo 1\necho 2', {
          confirmedUnbracketedHandle: 'term-other'
        })
      ).toBe(false)
      expect(pasted).toEqual([])
      expect(toasts).toHaveLength(1)

      // Confirmation matching the active handle sends the exact text.
      expect(
        sendTerminalHistoryText(controller, 'echo 1\necho 2', {
          confirmedUnbracketedHandle: 'term-1'
        })
      ).toBe(true)
      expect(pasted).toEqual(['echo 1\necho 2'])
    }
  })

  it('normalizes CRLF and bare CR for previews and detects trailing line breaks', () => {
    expect(formatTerminalHistoryPreviewText('a\r\nb\rc\nd')).toBe('a\nb\nc\nd')
    expect(hasTrailingTerminalHistoryLineBreak('rm -rf /\n')).toBe(true)
    expect(hasTrailingTerminalHistoryLineBreak('rm -rf /\r\n')).toBe(true)
    expect(hasTrailingTerminalHistoryLineBreak('rm -rf /\r')).toBe(true)
    expect(hasTrailingTerminalHistoryLineBreak('\necho ok')).toBe(false)
    expect(hasTrailingTerminalHistoryLineBreak('git status')).toBe(false)
  })
})
