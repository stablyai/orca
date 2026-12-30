import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { isPaneParsingReplay, replayIntoTerminalAsync } from './replay-guard'

it('tells a clipboard write before a replay from one inside it', async () => {
  const terminal = new Terminal({ allowProposedApi: true })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a replay reads only the id and the terminal.
  const pane = { id: 1, terminal } as unknown as ManagedPane
  const replaying = { current: new Map<number, number>() }
  const written: string[] = []
  terminal.parser.registerOscHandler(52, (data) => {
    if (!isPaneParsingReplay(replaying, pane)) {
      written.push(data)
    }
    return true
  })
  terminal.write('\x1b]52;c;before\x07')
  const first = replayIntoTerminalAsync(pane, replaying, 'one\x1b]52;c;inside\x07')
  terminal.write('\x1b]52;c;between\x07')
  const second = replayIntoTerminalAsync(pane, replaying, 'two\x1b]52;c;inside\x07')
  terminal.write('\x1b]52;c;after\x07')
  await Promise.all([first, second])
  await new Promise<void>((resolve) => terminal.write('', resolve))
  expect(written).toEqual(['c;before', 'c;between', 'c;after'])
  terminal.dispose()
})
