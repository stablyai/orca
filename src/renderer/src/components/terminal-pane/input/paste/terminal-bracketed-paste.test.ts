// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { describe, expect, it, vi } from 'vitest'
import { installInterruptInputIntent } from '../../pty-connection/agent-identity/interrupt-input-intent'
import type { ConnectPanePtySession } from '../../pty-connection/connect-pane-pty-session'
import { pasteTerminalText } from './terminal-bracketed-paste'

describe('terminal bracketed paste policy', () => {
  it('encodes Windows input-record newlines atomically and sanitizes escape bytes', () => {
    const terminal = {
      input: vi.fn(),
      paste: vi.fn()
    }

    pasteTerminalText(terminal, '\none\r\ntwo\x1b[201~', {
      windowsInputRecordNewline: 'alt-enter'
    })

    expect(terminal.input).toHaveBeenCalledWith('\x1b\rone\x1b\rtwo␛[201~')
    expect(terminal.paste).not.toHaveBeenCalled()
  })

  it('keeps single-line bracketed paste framing and ESC sanitization after Ctrl+C', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm only calls measureText on open().
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 10 })
    } as unknown as CanvasRenderingContext2D)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const terminal = new Terminal()
    try {
      terminal.open(container)
      const emitted: string[] = []
      terminal.onData((data) => emitted.push(data))
      await new Promise<void>((resolve) => terminal.write('\x1b[?2004h', resolve))
      expect(terminal.modes.bracketedPasteMode).toBe(true)

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the pane and identity fields read by installInterruptInputIntent.
      const session = {
        cacheKey: 'tab-1:leaf-1',
        pane: { id: 1, leafId: 'leaf-1', terminal },
        deps: {
          worktreeId: 'wt-1',
          tabId: 'tab-1',
          cwd: '/tmp',
          isVisibleRef: { current: true }
        },
        transport: { getPtyId: () => 'pty-1' }
      } as unknown as ConnectPanePtySession
      installInterruptInputIntent(session)
      session.observeAcceptedTerminalInput('\x03')

      pasteTerminalText(terminal, 'before\x1b[201~after')
      await new Promise<void>((resolve) => terminal.write('\x1b[?2004l', resolve))
      pasteTerminalText(terminal, 'plain')

      expect(emitted).toEqual(['\x1b[200~before␛[201~after\x1b[201~', 'plain'])
    } finally {
      terminal.dispose()
      container.remove()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })
})
