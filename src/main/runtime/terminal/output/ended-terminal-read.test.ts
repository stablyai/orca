import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'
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
    composer: { state: 'unknown', reason: 'screen-unavailable' },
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

it('retires an in-flight empty observation when input arrives without output', async () => {
  const runtime = new OrcaRuntimeService(null)
  const ptyId = 'provider-input'
  const started = Promise.withResolvers<void>()
  const delayed = Promise.withResolvers<PtyProviderBufferSnapshot>()
  const frame: PtyProviderBufferSnapshot = {
    data: '',
    source: 'headless',
    seq: 900,
    cols: 80,
    rows: 24,
    alternateScreen: true,
    visibleProjection: { lines: ['output', '❯'] }
  }
  let wait = true
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    supportsVisibleProjectionSnapshot: () => true,
    getSize: () => ({ cols: 80, rows: 24 }),
    serializeProviderBuffer: async (_id, opts) => {
      if (opts?.verifyComposer && wait) {
        started.resolve()
        return delayed.promise
      }
      return frame
    }
  })
  const handle = runtime.parts.records.preAllocateHandleForPty(ptyId)
  runtime.parts.registry.registerPty(ptyId, WORKTREE_ID, null, {
    tabId: 'tab',
    leafId: 'leaf',
    incarnationId: 'first'
  })
  runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(ptyId, {
    value: 900,
    generation: 'continued'
  })
  const read = () => runtime.parts.queries.readTerminal(handle, { screen: true })
  const pending = read()
  await Promise.race([
    started.promise,
    pending.then(() => {
      throw new Error('read finished before capture')
    })
  ])
  runtime.parts.records.terminalRunFacts.recordInput(ptyId, 'driving', 'x')
  wait = false
  const current = read()
  delayed.resolve({
    ...frame,
    visibleProjection: {
      ...frame.visibleProjection!,
      observation: 'empty',
      composer: { state: 'empty', inputRevision: 'old', incarnationId: 'first' }
    }
  })
  expect(await pending).toMatchObject({
    source: 'screen',
    composer: { state: 'unknown', reason: 'stale-frame' }
  })
  expect(await current).toMatchObject({
    source: 'screen',
    tail: ['output', '❯'],
    composer: { state: 'unknown', reason: 'unbound' }
  })
})

it('waits for a status repaint whose snapshot overtook the PTY stream, but rejects intervening input', async () => {
  const runtime = new OrcaRuntimeService(null)
  const ptyId = 'live-repaint'
  const size = { cols: 80, rows: 24 }
  const daemon = new HeadlessEmulator(size)
  const line = '─'.repeat(size.cols)
  const tick = '\x1b7\x1b[10;1Htick\x1b8'
  const initial = ['\x1b[2J\x1b[H', line, '\r\n❯ \x1b7\r\n', line, '\x1b8', tick].join('')
  let seq = initial.length
  let input = false
  try {
    await daemon.write(initial)
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      getSize: () => size,
      supportsVisibleProjectionSnapshot: () => true,
      serializeProviderBuffer: async (_id, opts) => {
        if (!opts?.verifyComposer) {
          return null
        }
        await daemon.write(tick)
        seq += tick.length
        const projection = projectTerminalVisibleLines(daemon, undefined, true)
        setImmediate(() => {
          if (input) {
            runtime.parts.records.terminalRunFacts.recordInput(ptyId, 'driving', 'x')
          }
          runtime.parts.ingestion.onPtyData(ptyId, tick, seq)
        })
        return {
          ...size,
          data: '',
          source: 'headless',
          alternateScreen: false,
          seq,
          visibleProjection: {
            ...projection,
            composer: { state: 'empty', incarnationId: 'run', inputRevision: 'rev' }
          }
        }
      }
    })
    const handle = runtime.parts.records.preAllocateHandleForPty(ptyId)
    runtime.parts.registry.registerPty(ptyId, WORKTREE_ID, null, {
      tabId: 'tab',
      leafId: 'leaf',
      incarnationId: 'run'
    })
    runtime.parts.ingestion.onPtyData(ptyId, initial, 1)
    const read = () => runtime.parts.queries.readTerminal(handle, { screen: true })
    expect((await read()).composer).toEqual({
      state: 'empty',
      incarnationId: 'run',
      inputRevision: 'rev'
    })
    input = true
    expect((await read()).composer).toEqual({ state: 'unknown', reason: 'stale-frame' })
  } finally {
    daemon.dispose()
  }
})
