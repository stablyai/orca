import { expect, it } from 'vitest'
import { committingSpawn } from '../layout/bind-first-pane.test-fixture'
import { setupTerminals, WORKTREE_ID } from '../layout/orca-runtime-layout-owner-start-fixture'
import { TerminalLineCursors } from './terminal-line-cursors'
import { buildRestoredTerminalTailSeed } from './tail/terminal-tail-restore-seed'

async function terminalThatPrinted(output: string) {
  const { runtime, terminals } = await setupTerminals(1)
  runtime.parts.ingestion.onPtyData('pty-1', output, 1)
  return { runtime, handle: terminals[0]!.handle }
}

it('reads what a terminal printed last after it ended, and only newer lines from a cursor', async () => {
  const { runtime, handle } = await terminalThatPrinted('one\r\n')
  const { nextCursor } = await runtime.parts.queries.readTerminal(handle)
  runtime.parts.ingestion.onPtyData('pty-1', 'two\r\nFINAL', 2)
  await runtime.parts.exits.onPtyExit('pty-1', 0)

  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    status: 'exited',
    tail: ['one', 'two', 'FINAL'],
    truncated: false
  })
  expect(await runtime.parts.queries.readTerminal(handle, { screen: true })).toMatchObject({
    source: 'screen-unavailable',
    tail: ['one', 'two', 'FINAL']
  })
  expect(
    await runtime.parts.queries.readTerminal(handle, { cursor: Number(nextCursor) })
  ).toMatchObject({
    tail: ['two'],
    truncated: false,
    nextCursor: '2'
  })
})

const ZSH_PROMPT = `\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m${' '.repeat(79)}\r \r\r\x1b[0m\x1b[J% \x1b[K`

it('keeps output without a final newline when zsh draws its next prompt', async () => {
  const { runtime, handle } = await terminalThatPrinted(`{"id":7}${ZSH_PROMPT}`)
  runtime.parts.ingestion.onPtyData(
    'pty-1',
    `svc\r\r\n[ .... ] Starting foo\r[  OK  ]\r\nlast${ZSH_PROMPT}`,
    2
  )
  runtime.parts.ingestion.onPtyData('pty-1', `echo done\r\r\ndone\r\n${ZSH_PROMPT}`, 3)

  expect((await runtime.parts.queries.readTerminal(handle)).tail).toEqual([
    '{"id":7}',
    '% svc',
    '[  OK  ] Starting foo',
    'last',
    '% echo done',
    'done',
    '%'
  ])
})

it.each([
  ['in one chunk', [0]],
  ['in the middle of leaving the screen', [0, -ZSH_PROMPT.length - 4]],
  ['before the prompt', [0, -ZSH_PROMPT.length]]
])('does not keep a closed full-screen dialog as output, split %s', async (_split, starts) => {
  const output = `% codex\r\n\x1b[?1049h\x1b[1;1HDo you trust the contents of this directory?\x1b[3;1H1. Yes, continue\x1b[?1049l${ZSH_PROMPT}`
  const { runtime, handle } = await terminalThatPrinted('')
  starts.forEach((start, index) =>
    runtime.parts.ingestion.onPtyData('pty-1', output.slice(start, starts[index + 1]), index + 1)
  )

  expect((await runtime.parts.queries.readTerminal(handle)).tail).toEqual(['% codex', '%'])
})

it('says when an ended terminal no longer has the lines a cursor asks for', async () => {
  const lines = Array.from({ length: 300 }, (_, index) => `line ${index}\r\n`)
  const { runtime, handle } = await terminalThatPrinted(lines.join(''))
  await runtime.parts.exits.onPtyExit('pty-1', 0)

  const read = await runtime.parts.queries.readTerminal(handle, { cursor: 100 })
  expect(read).toMatchObject({ truncated: true, oldestCursor: '180', nextCursor: '300' })
  expect(read.tail[0]).toBe('line 180')
  expect(read.tail.at(-1)).toBe('line 299')
  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({ truncated: true })
})

it('marks a line whose start the 4,000-character partial cap cut as truncated, before and after exit', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'z'.repeat(17_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', 'z'.repeat(23_000), 3)
  runtime.parts.ingestion.onPtyData('pty-1', `${'z'.repeat(20_000)}\n`, 4)

  const live = await runtime.parts.queries.readTerminal(handle, { cursor: 0 })
  expect(live).toMatchObject({ truncated: true, limited: false, nextCursor: '1' })
  expect(live.tail).toEqual(['z'.repeat(24_000)])
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: [],
    truncated: false,
    nextCursor: '1'
  })

  await runtime.parts.exits.onPtyExit('pty-1', 0)
  const ended = await runtime.parts.queries.readTerminal(handle, { cursor: 0 })
  expect(ended).toMatchObject({ truncated: true, nextCursor: '1' })
  expect(ended.tail).toEqual(['z'.repeat(24_000)])
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: [],
    truncated: false,
    nextCursor: '1'
  })
})

it('reports cursor truncation only for the page that contains a cut line', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'a'.repeat(6_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\nok\n', 3)
  runtime.parts.ingestion.onPtyData('pty-1', 'b'.repeat(7_000), 4)
  runtime.parts.ingestion.onPtyData('pty-1', '\ndone\n', 5)

  const readLine = (cursor: number) =>
    runtime.parts.queries.readTerminal(handle, { cursor, limit: 1 })
  expect(await readLine(0)).toMatchObject({
    tail: ['a'.repeat(4_000)],
    truncated: true
  })
  expect(await readLine(1)).toMatchObject({ tail: ['ok'], truncated: false })
  expect(await readLine(2)).toMatchObject({
    tail: ['b'.repeat(4_000)],
    truncated: true
  })
  expect(await readLine(3)).toMatchObject({ tail: ['done'], truncated: false })
})

it('keeps the end of an oversized completed line and marks it truncated after exit', async () => {
  const line = 'a'.repeat(27_232) + 'z'.repeat(32_768)
  const { runtime, handle } = await terminalThatPrinted(`${line}\n`)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: [line],
    truncated: false
  })

  await runtime.parts.exits.onPtyExit('pty-1', 0)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: ['z'.repeat(32_768)],
    truncated: true,
    nextCursor: '1'
  })
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: [],
    truncated: false,
    nextCursor: '1'
  })
})

it('clears truncation when carriage return and erase replace a cut line', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(5_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\r\x1b[Kdone\n', 3)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: ['done'],
    truncated: false
  })

  runtime.parts.ingestion.onPtyData('pty-1', 'y'.repeat(5_000), 4)
  runtime.parts.ingestion.onPtyData('pty-1', '\r\x1b[K', 5)
  runtime.parts.ingestion.onPtyData('pty-1', 'next\n', 6)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: ['next'],
    truncated: false
  })
})

it('keeps truncation when a redraw overwrites part of a cut line and clears it on full erase', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(5_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\b', 3)
  runtime.parts.ingestion.onPtyData('pty-1', '\rZ\n', 4)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: [`Z${'x'.repeat(3_999)}`],
    truncated: true
  })

  const second = await terminalThatPrinted('')
  second.runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(5_000), 2)
  second.runtime.parts.ingestion.onPtyData('pty-1', '\b', 3)
  second.runtime.parts.ingestion.onPtyData('pty-1', '\r\x1b[Kdone\n', 4)
  expect(
    await second.runtime.parts.queries.readTerminal(second.handle, { cursor: 0 })
  ).toMatchObject({
    tail: ['done'],
    truncated: false
  })
})

it('clears truncation when cursor up discards a cut partial line', async () => {
  const { runtime, handle } = await terminalThatPrinted(`before\n${'x'.repeat(5_000)}`)
  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[A\r\x1b[Kdone\n', 3)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: ['done'],
    truncated: false
  })
})

it('marks every redraw completion that still contains cut content', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(5_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\n\x1b[A\rZ\n', 3)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: [`Z${'x'.repeat(3_999)}`],
    truncated: true
  })
  await runtime.parts.exits.onPtyExit('pty-1', 0)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: [`Z${'x'.repeat(3_999)}`],
    truncated: true
  })

  const split = await terminalThatPrinted('')
  split.runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(5_000), 2)
  split.runtime.parts.ingestion.onPtyData('pty-1', '\n', 3)
  split.runtime.parts.ingestion.onPtyData('pty-1', '\x1b[A\rZ\n', 4)
  expect(await split.runtime.parts.queries.readTerminal(split.handle, { cursor: 1 })).toMatchObject(
    {
      tail: [`Z${'x'.repeat(3_999)}`],
      truncated: true
    }
  )
})

it('keeps visible-row cut state separate from transcript markers on multi-row redraws', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  const send = (data: string, at: number) => runtime.parts.ingestion.onPtyData('pty-1', data, at)

  send('ok\n', 2)
  send('x'.repeat(5_000), 3)
  send('\n', 4)
  send('\x1b[A\rZ\n', 5)
  send('\x1b[2A\rQ\n', 6)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 3 })).toMatchObject({
    tail: ['Qk'],
    truncated: false
  })

  const second = await terminalThatPrinted('')
  const sendSecond = (data: string, at: number) =>
    second.runtime.parts.ingestion.onPtyData('pty-1', data, at)
  sendSecond('x'.repeat(5_000), 2)
  sendSecond('\n', 3)
  sendSecond('ok\n', 4)
  sendSecond('\x1b[A\rOK\n', 5)
  sendSecond('\x1b[2A\rQ\n', 6)
  expect(
    await second.runtime.parts.queries.readTerminal(second.handle, { cursor: 3 })
  ).toMatchObject({
    tail: [`Q${'x'.repeat(3_999)}`],
    truncated: true
  })
})

it('keeps cut state when a split zsh marker changes the carried partial line', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(5_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', `%${' '.repeat(40)}`, 3)
  runtime.parts.ingestion.onPtyData('pty-1', `${' '.repeat(40)}\r \r% `, 4)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: ['x'.repeat(3_999)],
    truncated: true
  })
})

it('clears cut state when overwrite and erase together remove all cut content', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(5_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\n', 3)
  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[A\rdone\x1b[K\n', 4)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: ['done'],
    truncated: false
  })
})

it('preserves cut column ranges across redraw chunks', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(5_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\n', 3)
  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[A\rdone', 4)
  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[K\n', 5)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: ['done'],
    truncated: false
  })
})

it('shifts cut line markers when a continued pane or handle raises its line count', () => {
  const pty = {
    tailLinesTotal: 0,
    tailCutLineNumbers: [0]
  }
  const leaf = { ptyId: null, tailLinesTotal: 100 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake identity exposes only the maps read by TerminalLineCursors.
  const savedPaneIdentity = {
    ptys: new Map([['pty-new', pty]]),
    leaves: new Map([['tab::leaf', leaf]])
  } as never
  const savedPaneCursors = new TerminalLineCursors(savedPaneIdentity)

  expect(savedPaneCursors.continueSavedPane('pty-new', 'tab', 'leaf')).toBe(100)
  expect(pty.tailLinesTotal).toBe(100)
  expect(pty.tailCutLineNumbers).toEqual([100])

  const stopped = {
    connected: false,
    tailBuffer: [],
    tailPartialLine: '',
    tailPreview: '',
    releasedLinesTotal: 50,
    tailLinesTotal: 0
  }
  const next = {
    tailLinesTotal: 0,
    tailCutLineNumbers: [0],
    linesContinuedFrom: null
  }
  const handle = { handle: 'handle-1', ptyId: 'pty-stopped', tabId: 'tab', leafId: 'leaf' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake identity exposes only the maps read by TerminalLineCursors.
  const handleIdentity = {
    handles: new Map([['handle-1', handle]]),
    ptys: new Map<string, unknown>([
      ['pty-stopped', stopped],
      ['pty-next', next]
    ]),
    leaves: new Map()
  } as never
  const handleCursors = new TerminalLineCursors(handleIdentity)

  handleCursors.continueHandle('handle-1', 'pty-next')
  expect(next.linesContinuedFrom).toBe('pty-stopped')
  expect(next.tailLinesTotal).toBe(50)
  expect(next.tailCutLineNumbers).toEqual([50])
})

it('marks a partial line whose start the restore size limit cut', () => {
  const seed = buildRestoredTerminalTailSeed(`PREFIX${'\x1b[31m'.repeat(53_000)}VISIBLE`)

  expect(seed).not.toBeNull()
  expect(seed!.truncated).toBe(true)
  expect(seed!.cutLineNumbers).toContain(seed!.linesTotal)
})

it('clears restore cut state when replay replaces the sliced line', () => {
  const seed = buildRestoredTerminalTailSeed(`PREFIX${'\x1b[31m'.repeat(53_000)}\x1b[1G\x1b[2Kdone`)

  expect(seed).not.toBeNull()
  expect(seed!.partialLine).toBe('done')
  expect(seed!.cutLineNumbers).not.toContain(seed!.linesTotal)
})

it.each(['is closed', 'loses its workspace'])(
  'forgets the output once an ended terminal %s',
  async (event) => {
    const { runtime, handle } = await terminalThatPrinted('made-up secret\r\n')
    await runtime.parts.exits.onPtyExit('pty-1', 0)
    if (event === 'is closed') {
      await runtime.parts.tabClose.closeTerminal(handle)
    } else {
      runtime.parts.browser.releaseRemovedWorktreeHostSessions(WORKTREE_ID, 'worktree-removal')
    }
    expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
      status: 'exited',
      tail: []
    })
  }
)

it.each(['restartPane', 'terminal.create'])(
  'never types into the process %s starts in the pane of a finished command',
  async (route) => {
    const { runtime, terminals, showInWindow } = await setupTerminals(1)
    const { handle, tabId, paneKey } = terminals[0]!
    if (!tabId || !paneKey) {
      throw new Error('no terminal started')
    }
    await runtime.parts.launches.splitTerminal(handle, { direction: 'horizontal' })
    await showInWindow(tabId)
    runtime.parts.records.noteTerminalSpawnCommit({ id: 'pty-1' })
    runtime.parts.ingestion.onPtyData('pty-1', 'hello-out\r\n', 1)
    await runtime.parts.exits.onPtyExit('pty-1', 3, undefined, { hostExitConfirmed: true })
    const { terminals: listed } = await runtime.parts.queries.listTerminals(`id:${WORKTREE_ID}`)
    expect(listed.map((terminal) => terminal.handle)).toContain(handle)

    const bound = Promise.withResolvers<void>()
    const registered = Promise.withResolvers<void>()
    const bindPane = committingSpawn(runtime, async () => ({ id: 'pty-next' }))
    const written: string[] = []
    runtime.parts.ptyHost.setPtyController({
      spawn: async (args) => {
        const result = await bindPane(args)
        bound.resolve()
        await registered.promise
        return result
      },
      write: (ptyId) => {
        written.push(ptyId)
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => null
    })
    const started =
      route === 'restartPane'
        ? runtime.parts.layout.applyLayoutCommand({
            type: 'restartPane',
            workspace: WORKTREE_ID,
            tabId,
            paneKey
          })
        : runtime.parts.launches.createTerminal(`id:${WORKTREE_ID}`, {
            tabId,
            leafId: paneKey.slice(tabId.length + 1),
            reopensPane: true
          })
    await bound.promise
    const sent = runtime.parts.input.sendTerminal(
      handle,
      { text: 'rm x', enter: true },
      { inputKind: 'driving' }
    )
    const refused = expect(sent).rejects.toThrow('terminal_not_writable')
    registered.resolve()
    await started
    await refused
    expect(written).toEqual([])
    expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
      status: 'exited',
      tail: ['hello-out']
    })
  }
)
