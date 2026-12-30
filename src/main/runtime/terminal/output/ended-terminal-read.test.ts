import { expect, it } from 'vitest'
import { committingSpawn } from '../layout/bind-first-pane.test-fixture'
import { setupTerminals, WORKTREE_ID } from '../layout/orca-runtime-layout-owner-start-fixture'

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

it('keeps a 60k line split across PTY chunks for cursor reads before and after exit', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'z'.repeat(17_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', 'z'.repeat(23_000), 3)
  runtime.parts.ingestion.onPtyData('pty-1', `${'z'.repeat(20_000)}\n`, 4)

  const live = await runtime.parts.queries.readTerminal(handle, { cursor: 0 })
  expect(live).toMatchObject({ truncated: false, limited: false, nextCursor: '1' })
  expect(live.tail).toEqual(['z'.repeat(60_000)])

  await runtime.parts.exits.onPtyExit('pty-1', 0)
  const ended = await runtime.parts.queries.readTerminal(handle, { cursor: 0 })
  expect(ended).toMatchObject({ truncated: true, nextCursor: '1' })
  expect(ended.tail).toEqual(['z'.repeat(32_768)])

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    tail: [],
    truncated: false,
    nextCursor: '1'
  })
})

it('does not mark a whole 6k line truncated when a cursor-up redraw follows its newline', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(6_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\n\x1b[A', 3)

  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: ['x'.repeat(6_000)],
    truncated: false
  })
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: ['x'.repeat(6_000)],
    truncated: false
  })

  await runtime.parts.exits.onPtyExit('pty-1', 0)
  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: ['x'.repeat(6_000)],
    truncated: false
  })
})

it('keeps the full redraw line when the next chunk completes it', async () => {
  const { runtime, handle } = await terminalThatPrinted('\rhi')
  const suffix = 'x'.repeat(6_000)
  runtime.parts.ingestion.onPtyData('pty-1', `${suffix}\n`, 2)

  const expected = { tail: [`hi${suffix}`], truncated: false, limited: false, nextCursor: '1' }
  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject(expected)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject(expected)
  await runtime.parts.exits.onPtyExit('pty-1', 0)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject(expected)
})

it('keeps earlier lines when a clipped redraw is completed by split CRLF and keeps a subsequent CR reset', async () => {
  const header = Array.from({ length: 50 }, (_, i) => `line-${i}\n`).join('')
  const { runtime, handle } = await terminalThatPrinted(`${header}\r${'x'.repeat(6_000)}\r`)
  runtime.parts.ingestion.onPtyData('pty-1', '\n', 2)
  const read = await runtime.parts.queries.readTerminal(handle, { cursor: 0 })
  expect(read).toMatchObject({
    truncated: true,
    oldestCursor: '0',
    nextCursor: '51'
  })
  expect(read.tail.slice(0, 50)).toEqual(Array.from({ length: 50 }, (_, i) => `line-${i}`))
  expect(read.tail[50]).toBe('x'.repeat(4_000))
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 51 })).toMatchObject({
    tail: [],
    truncated: false,
    oldestCursor: '0',
    nextCursor: '51'
  })

  runtime.parts.ingestion.onPtyData('pty-1', `\r${'y'.repeat(6_000)}\r`, 3)
  runtime.parts.ingestion.onPtyData('pty-1', 'replacement\n', 4)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 51 })).toMatchObject({
    tail: ['replacement'],
    truncated: false,
    nextCursor: '52'
  })
})

it('reports only the clipped completion when erasing to the end of a line', async () => {
  const whole = 'w'.repeat(6_000)
  const { runtime, handle } = await terminalThatPrinted(whole)
  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[K\n', 2)
  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: [whole],
    truncated: false
  })
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: [whole],
    truncated: false,
    nextCursor: '1'
  })

  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(300_001), 3)
  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[K\n', 4)
  const expected = {
    tail: ['x'.repeat(4_000)],
    truncated: true,
    oldestCursor: '0',
    nextCursor: '2'
  }
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: [whole, 'x'.repeat(4_000)],
    truncated: true,
    oldestCursor: '0',
    nextCursor: '2'
  })
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject(expected)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 2 })).toMatchObject({
    tail: [],
    truncated: false,
    oldestCursor: '0',
    nextCursor: '2'
  })
  await runtime.parts.exits.onPtyExit('pty-1', 0)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject(expected)
})

it('keeps earlier lines and marks only a clipped line truncated when erase and newline arrive separately', async () => {
  const header = Array.from({ length: 50 }, (_, i) => `line-${i}\n`).join('')
  const { runtime, handle } = await terminalThatPrinted(`${header}${'x'.repeat(300_001)}`)
  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[K', 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\nnext\n', 3)

  const all = await runtime.parts.queries.readTerminal(handle, { cursor: 0 })
  expect(all).toMatchObject({
    truncated: true,
    oldestCursor: '0',
    nextCursor: '52'
  })
  expect(all.tail.slice(0, 50)).toEqual(Array.from({ length: 50 }, (_, i) => `line-${i}`))
  expect(all.tail.slice(50)).toEqual(['x'.repeat(4_000), 'next'])
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 51 })).toMatchObject({
    tail: ['next'],
    truncated: false,
    nextCursor: '52'
  })
})

it('keeps earlier lines when a clipped completion moves the cursor up in the same chunk', async () => {
  const header = Array.from({ length: 50 }, (_, i) => `line-${i}\n`).join('')
  const { runtime, handle } = await terminalThatPrinted(`${header}${'x'.repeat(300_001)}`)
  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[K\n\x1b[A', 2)
  const read = await runtime.parts.queries.readTerminal(handle, { cursor: 0 })
  expect(read).toMatchObject({ truncated: true, oldestCursor: '0', nextCursor: '51' })
  expect(read.tail.slice(0, 50)).toEqual(Array.from({ length: 50 }, (_, i) => `line-${i}`))
  expect(read.tail[50]).toBe('x'.repeat(4_000))

  runtime.parts.ingestion.onPtyData('pty-1', '\x1b[2K\x1b[1Greplacement\n', 3)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 51 })).toMatchObject({
    tail: ['replacement'],
    truncated: false,
    nextCursor: '52'
  })
})

it('keeps earlier completed lines when a clipped plain or CR partial completes across chunks', async () => {
  const expectedHeader = Array.from({ length: 50 }, (_, i) => `line-${i}`)
  const header = `${expectedHeader.join('\n')}\n`

  const plain = await terminalThatPrinted(header)
  let seq = 2
  for (let offset = 0; offset < 270_000; offset += 20_000) {
    plain.runtime.parts.ingestion.onPtyData(
      'pty-1',
      'z'.repeat(Math.min(20_000, 270_000 - offset)),
      seq++
    )
  }
  plain.runtime.parts.ingestion.onPtyData('pty-1', '\nnext-line\n', seq)
  expect(await plain.runtime.parts.queries.readTerminal(plain.handle)).toMatchObject({
    truncated: true,
    oldestCursor: '0',
    nextCursor: '52'
  })
  const plainAll = await plain.runtime.parts.queries.readTerminal(plain.handle, { cursor: 0 })
  expect(plainAll).toMatchObject({ truncated: true, oldestCursor: '0', nextCursor: '52' })
  expect(plainAll.tail.slice(0, 50)).toEqual(expectedHeader)
  expect(plainAll.tail.slice(50)).toEqual(['z'.repeat(4_000), 'next-line'])
  expect(
    await plain.runtime.parts.queries.readTerminal(plain.handle, { cursor: 51 })
  ).toMatchObject({ tail: ['next-line'], truncated: false, nextCursor: '52' })

  const control = await terminalThatPrinted(header)
  control.runtime.parts.ingestion.onPtyData('pty-1', `\r${'q'.repeat(2_500)}`, 2)
  control.runtime.parts.ingestion.onPtyData('pty-1', 'q'.repeat(2_500), 3)
  control.runtime.parts.ingestion.onPtyData('pty-1', '\nnext-line\n', 4)
  const controlPreview = await control.runtime.parts.queries.readTerminal(control.handle)
  expect(controlPreview).toMatchObject({ truncated: true, oldestCursor: '0', nextCursor: '52' })
  expect(controlPreview.tail.slice(0, 50)).toEqual(expectedHeader)
  const controlAll = await control.runtime.parts.queries.readTerminal(control.handle, { cursor: 0 })
  expect(controlAll).toMatchObject({ truncated: true, oldestCursor: '0', nextCursor: '52' })
  expect(controlAll.tail.slice(0, 50)).toEqual(expectedHeader)
  expect(controlAll.tail.slice(50)).toEqual(['q'.repeat(4_000), 'next-line'])
  expect(
    await control.runtime.parts.queries.readTerminal(control.handle, { cursor: 51 })
  ).toMatchObject({ tail: ['next-line'], truncated: false, nextCursor: '52' })
  expect(
    await control.runtime.parts.queries.readTerminal(control.handle, { cursor: 52 })
  ).toMatchObject({ tail: [], truncated: false, nextCursor: '52' })
})

it('keeps single-line carriage-return redraw partials capped at 4,000 characters', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', `\r${'a'.repeat(30_000)}${'b'.repeat(30_000)}`, 2)

  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: ['b'.repeat(4_000)],
    truncated: true
  })
})

it('keeps a trailing space on a 6k plain partial that continues across chunks', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', `${'x'.repeat(6_000)} `, 2)
  runtime.parts.ingestion.onPtyData('pty-1', 'y\n', 3)

  const line = `${'x'.repeat(6_000)} y`
  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: [line],
    truncated: false,
    limited: false
  })
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: [line],
    truncated: false,
    limited: false
  })
})

it('keeps a CRLF split after a long plain partial as one line break', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', `${'x'.repeat(6_000)}\r`, 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\nnext\r\n', 3)

  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: ['x'.repeat(6_000), 'next'],
    truncated: false
  })
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: ['x'.repeat(6_000), 'next'],
    truncated: false
  })
})

it('finishes a padded plain line without losing its text in cursor reads', async () => {
  const { runtime, handle } = await terminalThatPrinted(`hello${' '.repeat(262_144)}`)
  runtime.parts.ingestion.onPtyData('pty-1', '\n', 2)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: ['hello'],
    truncated: false
  })
  await runtime.parts.exits.onPtyExit('pty-1', 0)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: ['hello'],
    truncated: false
  })
})

it('keeps earlier output when trailing padding fills the character budget', async () => {
  const { runtime, handle } = await terminalThatPrinted('important\n')
  runtime.parts.ingestion.onPtyData('pty-1', ' '.repeat(262_144), 2)
  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: ['important'],
    truncated: false
  })

  runtime.parts.ingestion.onPtyData('pty-1', '\n', 3)
  await runtime.parts.exits.onPtyExit('pty-1', 0)
  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: ['important', ''],
    truncated: false
  })
})

it('charges blanks that become interior without evicting lines that still fit', async () => {
  const prefix = 'x'.repeat(262_137)
  const { runtime, handle } = await terminalThatPrinted(`ok\n${prefix} \t`)
  runtime.parts.ingestion.onPtyData('pty-1', `end${' '.repeat(4_001)}`, 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\n', 3)

  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 0 })).toMatchObject({
    tail: ['ok', `${prefix} \tend`],
    truncated: false
  })
})

it('joins a surrogate pair split across chunks just under the 256 KiB budget', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'a'.repeat(262_140), 2)
  runtime.parts.ingestion.onPtyData('pty-1', '\ud83d', 3)
  runtime.parts.ingestion.onPtyData('pty-1', '\ude00\n', 4)

  const read = await runtime.parts.queries.readTerminal(handle, { cursor: 0 })
  expect(read).toMatchObject({ truncated: false })
  expect(read.tail).toHaveLength(1)
  expect(read.tail[0]).toHaveLength(262_142)
  expect(read.tail[0]!.endsWith('😀')).toBe(true)
})

it('caps a carriage-return redraw after a long plain partial at 4,000 characters', async () => {
  const { runtime, handle } = await terminalThatPrinted('')
  runtime.parts.ingestion.onPtyData('pty-1', 'x'.repeat(10_000), 2)
  runtime.parts.ingestion.onPtyData('pty-1', `\r${'b'.repeat(30_000)}`, 3)

  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: ['b'.repeat(4_000)],
    truncated: true
  })

  runtime.parts.ingestion.onPtyData('pty-1', 'c'.repeat(5_000), 4)
  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    tail: ['c'.repeat(4_000)],
    truncated: true
  })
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
