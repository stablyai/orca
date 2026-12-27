import { expect, it } from 'vitest'
import { setupTerminals, WORKTREE_ID } from '../layout/orca-runtime-layout-owner-start-fixture'

async function terminalThatPrinted(output: string) {
  const { runtime, terminals } = await setupTerminals(1)
  runtime.parts.ingestion.onPtyData('pty-1', output, 1)
  return { runtime, handle: terminals[0]!.handle }
}

it('reads what a terminal printed last after it ended, and only newer lines from a cursor', async () => {
  const { runtime, handle } = await terminalThatPrinted('one\r\n')
  const { nextCursor } = await runtime.readTerminal(handle)
  runtime.parts.ingestion.onPtyData('pty-1', 'two\r\nFINAL', 2)
  await runtime.parts.exits.onPtyExit('pty-1', 0)

  expect(await runtime.readTerminal(handle)).toMatchObject({
    status: 'exited',
    tail: ['one', 'two', 'FINAL'],
    truncated: false
  })
  expect(await runtime.readTerminal(handle, { screen: true })).toMatchObject({
    source: 'screen-unavailable',
    tail: ['one', 'two', 'FINAL']
  })
  expect(await runtime.readTerminal(handle, { cursor: Number(nextCursor) })).toMatchObject({
    tail: ['two'],
    truncated: false,
    nextCursor: '2'
  })
})

it('says when an ended terminal no longer has the lines a cursor asks for', async () => {
  const lines = Array.from({ length: 300 }, (_, index) => `line ${index}\r\n`)
  const { runtime, handle } = await terminalThatPrinted(lines.join(''))
  await runtime.parts.exits.onPtyExit('pty-1', 0)

  const read = await runtime.readTerminal(handle, { cursor: 100 })
  expect(read).toMatchObject({ truncated: true, oldestCursor: '180', nextCursor: '300' })
  expect(read.tail[0]).toBe('line 180')
  expect(read.tail.at(-1)).toBe('line 299')
  expect(await runtime.readTerminal(handle)).toMatchObject({ truncated: true })
})

it.each(['is closed', 'loses its workspace'])(
  'forgets the output once an ended terminal %s',
  async (event) => {
    const { runtime, handle } = await terminalThatPrinted('made-up secret\r\n')
    await runtime.parts.exits.onPtyExit('pty-1', 0)
    if (event === 'is closed') {
      await runtime.parts.tabClose.closeTerminal(handle)
    } else {
      runtime.releaseRemovedWorktreeHostSessions(WORKTREE_ID, 'worktree-removal')
    }
    expect(await runtime.readTerminal(handle)).toMatchObject({ status: 'exited', tail: [] })
  }
)
