import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { readTerminalComposerTypedText } from '#shared/terminal/input/terminal-composer-draft'
import { providerVisibleScreenHasComposerDraft } from '../input/agent-composer-draft-reader'
import { setupTerminals, WORKTREE_ID } from '../layout/orca-runtime-layout-owner-start-fixture'
import { buildVisibleSnapshotReadFallback } from '../output/tail/terminal-tail-read'

const FRAME = '─'.repeat(80)

async function projectVisible(data: string) {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 8 })
  try {
    await emulator.write(data)
    return projectTerminalVisibleLines(emulator)
  } finally {
    emulator.dispose()
  }
}

it('reports a verified empty draft while omitting an untyped dim suggestion', async () => {
  const projection = await projectVisible(
    `${FRAME}\r\n❯ \x1b[2mproceed with the release\r\n  and close the pull request\x1b[22m\x1b[1A\x1b[3G`
  )
  expect(projection.draft).toBe('')
  expect(projection.lines.join('\n')).not.toContain('proceed with the release')
})

it('keeps Claude side art and status text out of an empty or multiline draft', async () => {
  const footer = `${'─'.repeat(64)}     -+-\r\n  当前会话上下文${' '.repeat(51)}(o o)`
  const empty = await projectVisible(`${FRAME}\r\n❯ \x1b7\r\n${footer}\x1b8`)
  expect(empty.draft).toBeUndefined()
  const draft = await projectVisible(`${FRAME}\r\n❯ first\x1b7\r\n  second\r\n${footer}\x1b8`)
  expect(draft.draft).toBe('first\nsecond')
})

it('keeps typed text when the caret sits on a dim completion', async () => {
  const projection = await projectVisible(
    `\x1b[?25l${FRAME}\r\n❯ /mo\x1b7\x1b[7md\x1b[27m\x1b[2mel\x1b[22m\r\n${FRAME}\x1b8`
  )
  expect(projection.draft).toBe('/mo')
})

it('reads a dim suggestion as empty after full-screen Claude loses focus', async () => {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 8 })
  try {
    await emulator.write(
      `\x1b[?1049h\x1b[?1004h\x1b[?25l\x1b[H${FRAME}\r\n❯ \x1b7\x1b[2mrun the tests again\x1b[0m\r\n${FRAME}\x1b8`
    )
    expect(readTerminalComposerTypedText(emulator.getCursorLineContext())).toBe('')
  } finally {
    emulator.dispose()
  }
})

it('reads a draft whole, past a prompt sign copied into it, or not at all', async () => {
  const copied = await projectVisible(`${FRAME}\r\n❯ why\r\n  ❯ npm test\x1b7\r\n${FRAME}\x1b8`)
  expect(copied.draft).toBe('why\n❯ npm test')

  const emulator = new HeadlessEmulator({ cols: 80, rows: 8 })
  try {
    const hiddenRows = `─── ↓ 5 more ${'─'.repeat(67)}`
    await emulator.write(`${FRAME}\r\n❯ first\r\n  second\x1b7\r\n${hiddenRows}\x1b8`)
    const scrolled = projectTerminalVisibleLines(emulator)
    expect(scrolled).not.toHaveProperty('draft')
    expect(scrolled).not.toHaveProperty('composerDraft')
    expect(scrolled.lines).toContain('❯ first')
    // Mail still waits where only the daemon's snapshot shows it.
    expect(providerVisibleScreenHasComposerDraft(scrolled, 'claude', false, true)).toBe(true)
    expect(readTerminalComposerTypedText(emulator.getCursorLineContext())).toBeNull()
  } finally {
    emulator.dispose()
  }
})

it('hands a phone the visible part of a scrolled draft only when the whole is too tall to clear', async () => {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 40 })
  const read = async (lines: string[], hiddenRows: number) => {
    await emulator.write(
      `\x1b[H\x1b[2J${FRAME}\r\n❯ \x1b7${lines.join('\r\n  ')}\r\n─── ↓ ${hiddenRows} more ${'─'.repeat(67)}\x1b8`
    )
    const projection = projectTerminalVisibleLines(emulator)
    // A check before Enter must not take the part for the whole.
    expect(projection).not.toHaveProperty('draft')
    const stream = { handle: 'term', status: 'running' as const, tail: [], truncated: false }
    return buildVisibleSnapshotReadFallback({ ...stream, nextCursor: null }, projection, 1)
  }
  try {
    const tall = Array.from({ length: 18 }, (_, index) => `line ${index + 1}`)
    expect((await read(tall, 2)).draft).toBe(`${tall.join('\n')}\n\n`)
    expect((await read(tall.slice(0, 15), 1)).draft).toBe(`${tall.slice(0, 15).join('\n')}\n`)
    expect(await read(tall.slice(0, 10), 3)).not.toHaveProperty('draft')
  } finally {
    emulator.dispose()
  }
})

it('lets a phone clear a launch prompt that wraps past its box until that prompt is sent', async () => {
  const { runtime, terminals } = await setupTerminals(1)
  const { handle, paneKey } = terminals[0]!
  runtime.parts.graph.attachWindow(1)
  runtime.parts.ingestion.onPtyData(
    'pty-1',
    `\x1b[?1049h\x1b[H\x1b[2J─── ↑ 18 more ${'─'.repeat(66)}\r\n  wrapped\x1b7\r\n${FRAME}\x1b8`,
    1
  )
  const park = (text: string) =>
    runtime.parts.graph.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      viewByWorkspace: {
        [WORKTREE_ID]: { activeGroupId: null, launchDrafts: { [paneKey!]: { text, createdAt: 1 } } }
      }
    })
  const drafts = async () => [
    (await runtime.parts.queries.readTerminal(handle, { screen: true })).draft,
    (await runtime.parts.queries.readTerminal(handle)).draft
  ]
  const tooTall = `wrapped${'\n'.repeat(18)}`

  expect(await drafts()).toEqual([tooTall, tooTall])
  // Rows the person typed into it are not Orca's to clear.
  await park('one long line')
  expect(await drafts()).toEqual([tooTall, tooTall])
  await park('one long wrapped line')
  expect(await drafts()).toEqual([undefined, undefined])
  runtime.parts.startupPrompts.nativeChatDraftResolutions.notify(handle, {
    text: 'one long wrapped line',
    createdAt: 1
  })
  expect(await drafts()).toEqual([tooTall, tooTall])
  await park('line\n'.repeat(15))
  expect(await drafts()).toEqual([tooTall, tooTall])
})
