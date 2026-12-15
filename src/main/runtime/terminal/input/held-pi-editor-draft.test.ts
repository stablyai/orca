import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
<<<<<<< HEAD
import { TopoRuntimeService } from '../../topo-runtime'
=======
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { terminalDisplayWidth } from '../../../../shared/terminal/display-width/terminal-display-width'
import {
  piComposerHoldsDraft,
  readPiComposerDraft
} from '../../../../shared/terminal/input/pi-composer'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

const FIXTURES_DIR = join(__dirname, '../../__fixtures__')
/** Real Pi captures: a paste lands in a glyph-less editor between two rules (#54065). */
const captureText = (name: string): string => readFileSync(join(FIXTURES_DIR, name), 'utf8')

async function replay(name: string): Promise<HeadlessEmulator> {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 30 })
  await emulator.write(captureText(name))
  return emulator
}

/** A live Pi pane: it paints `pi-1-8-composer-draft.txt` once a paste lands. */
<<<<<<< HEAD
async function startPiPane(options: PiPaneOptions) {
  const runtime = new TopoRuntimeService()
  const writes: string[] = []
  let now = 10_000
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, { launchAgent?: string; incarnationId?: string | null }>
    handles: Map<string, unknown>
    headlessTerminals: Map<string, { writeChain: Promise<void> }>
  }
  const feed = (chunk: string): void => {
    runtime.onPtyData('pty-pi', chunk, ++now)
  }
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
        feed(captureText('pi-1-8-composer-draft.txt'))
      } else if (data === '\r') {
        const screen = options.onEnter(writes.filter((chunk) => chunk === '\r').length)
        if (screen !== undefined) {
          feed(screen)
        }
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'pi',
    getSize: () => ({ cols: 100, rows: 30 })
=======
async function startPiPane(onEnter: (enters: number) => string | undefined) {
  const pane = await startHeldPromptPane({
    agent: 'pi',
    idleScreen: captureText('pi-1-8-composer-submitted.txt'),
    afterPaste: captureText('pi-1-8-composer-draft.txt'),
    onEnter
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  })
  return {
    ...pane,
    send: (prompt: string) => pane.send(prompt, { inputKind: 'orchestration' })
  }
}

describe('Pi held editor draft and gated submit retry (#54065)', () => {
  it('reads Pi’s editor, so a dropped Enter is retried only while our task is still there', async () => {
    const held = readPiComposerDraft(
      (await replay('pi-1-8-composer-draft.txt')).getCursorLineContext()
    )
    expect(held).toBe('hello draft line one')
    expect(isHeldAgentPromptDraft(held ?? undefined, 'hello draft line one', 1)).toBe(true)
    // A user's own words in the editor must never be submitted by the retry.
    expect(isHeldAgentPromptDraft(held ?? undefined, 'another task', 1)).toBe(false)

    const multiline = readPiComposerDraft(
      (await replay('pi-1-8-composer-multiline.txt')).getCursorLineContext()
    )
    expect(multiline).toBe('line one\nline two\nline three')
    expect(
      isHeldAgentPromptDraft(multiline ?? undefined, 'line one\nline two\nline three', 1)
    ).toBe(true)

    const ruleShaped = readPiComposerDraft(
      (await replay('pi-1-8-composer-rule-shaped.txt')).getCursorLineContext()
    )
    expect(ruleShaped).toBe('intro\n──────────\nrest of the task text here')

    // Pi pads its rules by cells, so a wide-glyph status leaves the top rule fewer chars than the bottom one.
    const status = '── ⏳ 処理中 '
    const wideStatusEditor = new HeadlessEmulator({ cols: 100, rows: 30 })
    await wideStatusEditor.write(
      `${status}${'─'.repeat(100 - terminalDisplayWidth(status))}\r\n` +
        `typed draft\r\n${'─'.repeat(100)}\x1b[2;12H`
    )
    const wideStatusContext = wideStatusEditor.getCursorLineContext()!
    expect(readPiComposerDraft(wideStatusContext)).toBe('typed draft')
    expect(piComposerHoldsDraft(wideStatusContext)).toBe(true)

    const submitted = readPiComposerDraft(
      (await replay('pi-1-8-composer-submitted.txt')).getCursorLineContext()
    )
    expect(isHeldAgentPromptDraft(submitted ?? undefined, 'hello draft line one', 1)).toBe(false)
  })

  it('re-presses Enter while Pi’s editor still shows the task, and stops once it is taken', async () => {
    // Pi drops the first Enter while starting up and submits only on the retried one.
    const pane = await startPiPane((enters) =>
      enters === 2 ? captureText('pi-1-8-composer-submitted.txt') : undefined
    )
    try {
      expect((await pane.send('hello draft line one')).accepted).toBe(true)
      expect(pane.bareEnters()).toBe(2)
    } finally {
      await pane.exit()
    }
  })

  // It would outlast the default test timeout if the send polled Pi's 20 s budget.
  it('ends the retry at the first empty editor once Pi took the first Enter', async () => {
    const pane = await startPiPane(() => captureText('pi-1-8-composer-submitted.txt'))
    try {
      expect((await pane.send('hello draft line one')).accepted).toBe(true)
      expect(pane.bareEnters()).toBe(1)
    } finally {
      await pane.exit()
    }
  })
})
