import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PredictiveEchoOverlayState } from '../../../../../../shared/terminal/predictive-echo/contracts'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import {
  installPanePredictiveEcho,
  type PanePredictiveEchoController
} from './pane-predictive-echo-controller'

const drawn = vi.hoisted((): { overlay: PredictiveEchoOverlayState | null } => ({ overlay: null }))

// Why: the DOM overlay needs a rendered xterm; what it is asked to draw is what these tests check.
vi.mock('./terminal-predictive-echo-overlay', () => ({
  createTerminalPredictiveEchoOverlay: () => ({
    render: (state: PredictiveEchoOverlayState) => {
      drawn.overlay = state
    },
    hide: () => {},
    invalidateMetrics: () => {},
    dispose: () => {}
  })
}))
// Why: prediction starts off, as by default; the tests switch it on the controller like Settings.
vi.mock('./remote-echo-settings-sync', () => ({
  readPanePredictiveEchoConfig: () => ({ mode: 'off', style: 'underline' }),
  subscribePredictiveEchoSettings: () => () => {}
}))

// bash at an 80x24 prompt: it echoes a typed key as itself and Backspace as `\b\x1b[K`.
const PROMPT = 'user@host:~/project$ '
const SUB_PROMPT = 'user@host:~/project/sub$ '
const BACKSPACE = '\x7f'

type Pane = {
  terminal: Terminal
  session: ConnectPanePtySession
  controller: PanePredictiveEchoController
}

const panes: Pane[] = []

afterEach(() => {
  for (const pane of panes.splice(0)) {
    pane.controller.dispose()
    pane.terminal.dispose()
  }
  drawn.overlay = null
})

const write = (terminal: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve))

/**
 * An SSH pane at the prompt after `size.lines` line feeds, connected as panes connect: reset()
 * before its first key.
 */
async function openPane(size = { rows: 24, scrollback: 1000, lines: 0 }): Promise<Pane> {
  const { rows, scrollback, lines } = size
  const terminal = new Terminal({ cols: 80, rows, scrollback, allowProposedApi: true })
  await write(terminal, `${'\r\n'.repeat(lines)}${PROMPT}`)
  const stub = {
    pane: { id: 1, terminal },
    transport: { isConnected: () => true, sendInput: () => true },
    deps: { isVisibleRef: { current: true }, replayingPanesRef: { current: new Map() } },
    ownerContext: { connectionId: 'ssh-connection' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies every session field the controller and these tests read: the pane, the transport's connection and input, visibility, replay state and the SSH connection id.
  const session = stub as unknown as ConnectPanePtySession
  const controller = installPanePredictiveEcho(session)
  controller.reset()
  const pane = { terminal, session, controller }
  panes.push(pane)
  return pane
}

/** A typed key, then the shell's echo when given, parsed before the controller reconciles. */
async function type(pane: Pane, key: string, echo?: string): Promise<void> {
  pane.controller.onUserInput(key, true)
  if (echo !== undefined) {
    await write(pane.terminal, echo)
    pane.controller.reconcileAfterParse()
  }
}

async function typeEchoed(pane: Pane, text: string): Promise<void> {
  for (const key of text) {
    await type(pane, key, key)
  }
}

/** The cursor row as the pane draws it: xterm's cells under the predicted ones, and the cursor. */
function drawnRow({ terminal }: Pane): string {
  const overlay = drawn.overlay?.visible ? drawn.overlay : null
  const buffer = terminal.buffer.active
  const line = buffer.getLine(buffer.baseY + (overlay?.cursorRow ?? buffer.cursorY))!
  const cells = [...line.translateToString(false)]
  for (const cell of overlay?.cells ?? []) {
    cells[cell.col] = cell.char
  }
  return `${cells.join('').trimEnd()} @${overlay?.cursorCol ?? buffer.cursorX}`
}

describe('predictive echo after input it did not see', () => {
  it('predicts Backspace into text typed before prediction was turned on', async () => {
    const pane = await openPane()
    await typeEchoed(pane, 'ls')
    pane.controller.setMode('always')
    await type(pane, 'x', 'x')
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    // Before: the engine took the cursor at `x`, after `ls`, as the command start and held this
    // Backspace until the echo of the first one.
    expect(drawnRow(pane)).toBe(`${PROMPT}l @22`)
  })

  it('predicts Backspace into text typed while prediction was off after a command', async () => {
    const pane = await openPane()
    pane.controller.setMode('always')
    await typeEchoed(pane, 'echo hi')
    await type(pane, '\r', `\r\nhi\r\n${PROMPT}`)
    pane.controller.setMode('off')
    await typeEchoed(pane, 'ls')
    pane.controller.setMode('always')
    await type(pane, 'x', 'x')
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    // Before: the Enter of `echo hi` let the engine learn the start again at `x`, after `ls`.
    expect(drawnRow(pane)).toBe(`${PROMPT}l @22`)
  })

  it('predicts Backspace into pasted text', async () => {
    const pane = await openPane()
    pane.controller.setMode('always')
    // A paste writes to the transport without passing through key input.
    pane.session.transport.sendInput('ls', 'driving')
    await write(pane.terminal, 'ls')
    await type(pane, 'x', 'x')
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    expect(drawnRow(pane)).toBe(`${PROMPT}l @22`)
  })

  it('still stops Backspace at the start of a pane’s first command line', async () => {
    const pane = await openPane()
    pane.controller.setMode('always')
    await typeEchoed(pane, 'ls')
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    expect(drawnRow(pane)).toBe(`${PROMPT.trimEnd()} @21`)
  })

  it('learns the command start at the first key after a command run while prediction was off', async () => {
    const pane = await openPane()
    await typeEchoed(pane, 'ls')
    await type(pane, '\r', `\r\nnotes.txt\r\n${PROMPT}`)
    pane.controller.setMode('always')
    await type(pane, 'a', 'a')
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    expect(drawnRow(pane)).toBe(`${PROMPT.trimEnd()} @21`)
  })

  it('learns the command start at the first key after a startup command', async () => {
    const pane = await openPane()
    pane.controller.setMode('always')
    // The startup command writes to the transport with its Enter, as an agent launch does.
    pane.session.transport.sendInput('true\r', 'launch')
    await write(pane.terminal, `true\r\n${PROMPT}`)
    await type(pane, 'a', 'a')
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    expect(drawnRow(pane)).toBe(`${PROMPT.trimEnd()} @21`)
  })

  it('learns the command start again at the first Enter it sees', async () => {
    const pane = await openPane()
    await typeEchoed(pane, 'ls')
    pane.controller.setMode('always')
    await type(pane, 'x', 'x')
    await type(pane, '\r', `\r\nbash: lsx: command not found\r\n${PROMPT}`)
    await type(pane, 'a', 'a')
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    expect(drawnRow(pane)).toBe(`${PROMPT.trimEnd()} @21`)
  })

  it('learns the command start after an Enter it did not see, and keeps it through a resize', async () => {
    const pane = await openPane()
    pane.controller.setMode('always')
    await typeEchoed(pane, 'true')
    await type(pane, '\r', `\r\n${PROMPT}`)
    pane.controller.setMode('off')
    await typeEchoed(pane, 'cd sub')
    await type(pane, '\r', `\r\n${SUB_PROMPT}`)
    pane.controller.setMode('always')
    await typeEchoed(pane, 'ls')
    pane.controller.onResize()
    await type(pane, 'x', 'x')
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    await type(pane, BACKSPACE)
    // Before: the engine kept the first prompt's start, so the fourth Backspace moved into this
    // prompt. The resize must not learn the start again from where `cd sub` ended.
    expect(drawnRow(pane)).toBe(`${SUB_PROMPT.trimEnd()} @25`)
  })

  it('does not learn the command start from a key typed before the echo of an Enter it did not see', async () => {
    const pane = await openPane()
    await typeEchoed(pane, 'ls')
    await type(pane, '\r')
    pane.controller.setMode('always')
    // Typed before the Enter's echo, so the shell draws it after the next prompt.
    await type(pane, 'l', `\r\nnotes.txt\r\n${PROMPT}l`)
    await type(pane, 's', 's')
    await type(pane, BACKSPACE)
    // Before: the engine took `ls` on the old line as part of the prompt and held this Backspace.
    expect(drawnRow(pane)).toBe(`${PROMPT}l @22`)
  })

  it('does not learn the command start from a late echo after an Enter it did not see', async () => {
    const pane = await openPane()
    // `ls` and Enter typed while prediction was off, before any echo; then the echo of `ls`.
    await type(pane, 'l')
    await type(pane, 's')
    await type(pane, '\r')
    await write(pane.terminal, 'ls')
    pane.controller.setMode('always')
    await type(pane, 'l', `\r\nnotes.txt\r\n${PROMPT}l`)
    await type(pane, 's', 's')
    await type(pane, BACKSPACE)
    // Before: the echo of `ls` moved the cursor along the old row, so the engine took `ls` there as
    // part of the prompt and held this Backspace.
    expect(drawnRow(pane)).toBe(`${PROMPT}l @22`)
  })

  it('learns the start on the same row of a full scrollback after an unseen Enter', async () => {
    // 5 rows and 3 lines of scrollback, full: the next line keeps the row number of the last one.
    const pane = await openPane({ rows: 5, scrollback: 3, lines: 12 })
    await typeEchoed(pane, 'cd sub')
    await type(pane, '\r', `\r\n${SUB_PROMPT}`)
    pane.controller.setMode('always')
    await type(pane, 'x', 'x')
    for (let refused = 0; refused < 4; refused += 1) {
      await type(pane, BACKSPACE)
    }
    // Before: with no start learned yet, only another row ended the line, so none was learned
    // here, and the Backspaces past `x` were drawn into the prompt, down to column 22.
    expect(drawnRow(pane)).toBe(`${SUB_PROMPT}@25`)
  })
})
