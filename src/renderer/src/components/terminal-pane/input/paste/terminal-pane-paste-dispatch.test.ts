import { describe, expect, it, vi } from 'vitest'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '../../../../../../shared/terminal/input/terminal-bracketed-paste-text'
import { TERMINAL_PASTE_DIRECT_MAX_BYTES } from './terminal-paste-limits'
import { pasteTextIntoTerminalPane } from './terminal-pane-paste-dispatch'

const PTY_ID = 'remote:env-1:pty-1'

function createPaneFixture(text: string, afterWrite: (writeCount: number) => void = () => {}) {
  const written: string[] = []
  const state = { holding: false, mounted: true }
  const transport = {
    getPtyId: () => PTY_ID,
    isConnected: () => true,
    isHoldingInput: () => state.holding,
    sendInput: vi.fn(() => true),
    sendInputAccepted: vi.fn(async (data: string) => {
      written.push(data)
      afterWrite(written.length)
      return true
    })
  }
  const terminal = {
    modes: { bracketedPasteMode: true },
    options: { ignoreBracketedPasteMode: false },
    input: vi.fn(),
    paste: vi.fn()
  }
  const paste = () =>
    pasteTextIntoTerminalPane({
      pane: { id: 1, leafId: 'leaf-1', terminal },
      text,
      source: 'paste-event',
      ptyId: PTY_ID,
      runtime: { platform: 'darwin', runtimeKey: `remote:${PTY_ID}`, kind: 'remote-runtime' },
      transport,
      inputKind: 'driving',
      isTargetCurrent: () => true,
      canContinue: () => state.mounted
    })
  return { written, state, terminal, paste }
}

const chunkedText = `${'x'.repeat(TERMINAL_PASTE_DIRECT_MAX_BYTES + 1024)}\nlast line`

describe('pasteTextIntoTerminalPane chunked bracketed paste', () => {
  it.each([
    { name: 'the transport starts holding input', holding: true, mounted: true, closes: true },
    { name: 'the pane unmounts', holding: false, mounted: false, closes: false },
    {
      name: 'the pane unmounts while the transport holds input',
      holding: true,
      mounted: false,
      closes: false
    }
  ])(
    'after the first chunk, $name: sends the close only if the target is still there',
    async (c) => {
      const fixture = createPaneFixture(chunkedText, (writeCount) => {
        if (writeCount === 2) {
          fixture.state.holding = c.holding
          fixture.state.mounted = c.mounted
        }
      })

      const result = await fixture.paste()

      expect(result).toMatchObject({ status: 'cancelled', reason: 'target-disconnected' })
      expect(fixture.written[0]).toBe(BRACKETED_PASTE_START)
      expect(fixture.written).toHaveLength(c.closes ? 3 : 2)
      expect(fixture.written.at(-1) === BRACKETED_PASTE_END).toBe(c.closes)
    }
  )

  it('writes every chunk and one close when nothing interrupts it', async () => {
    const fixture = createPaneFixture(chunkedText)

    const result = await fixture.paste()

    expect(result.status).toBe('pasted')
    expect(fixture.written[0]).toBe(BRACKETED_PASTE_START)
    expect(fixture.written.filter((data) => data === BRACKETED_PASTE_END)).toHaveLength(1)
    expect(fixture.written.at(-1)).toBe(BRACKETED_PASTE_END)
    expect(fixture.written.length).toBeGreaterThan(3)
  })

  it('pastes a small text through the terminal without touching the PTY writer', async () => {
    const fixture = createPaneFixture('echo hi\nls')
    fixture.state.holding = true

    const result = await fixture.paste()

    expect(result.status).toBe('pasted')
    expect(fixture.written).toEqual([])
    expect(fixture.terminal.paste).toHaveBeenCalledTimes(1)
  })
})
