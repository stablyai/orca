import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { createReplyFileLinkReader } from './terminal-reply-file-links'

it('resolves repeated Codex labels only while the full row identifies each file', async () => {
  const terminal = new Terminal({ cols: 80, rows: 4, allowProposedApi: true })
  const write = (text: string) => new Promise<void>((done) => terminal.write(text, done))
  let previousReply: string | undefined
  const read = createReplyFileLinkReader(
    () => ({
      agentType: 'codex',
      state: 'done',
      prompt: '',
      paneKey: 'tab:pane',
      updatedAt: 1,
      stateStartedAt: 1,
      stateHistory: [],
      lastAssistantMessage: '[PDF](./a.pdf) and [PDF](./b.pdf)',
      lastCompletedAssistantMessage: previousReply
    }),
    () => terminal.buffer.active
  )
  try {
    await write('\x1b[?1049h• \x1b[4mPDF\x1b[24m and \x1b[4mPDF\x1b[24m')
    const links = read(1)
    expect(links.map(({ range, parsed }) => [range.start.x, parsed.pathText])).toEqual([
      [3, './a.pdf'],
      [11, './b.pdf']
    ])
    expect(links[0].isBufferValid()).toBe(true)
    await write('\r\x1b[6Cfor')
    expect(links[0].isBufferValid()).toBe(false)
    expect(read(1)).toEqual([])

    await write('\r\x1b[6Cand')
    previousReply = '[PDF](./c.pdf) and [PDF](./d.pdf)'
    expect(read(1)).toEqual([])
  } finally {
    terminal.dispose()
  }
})

it('leaves a repeated label unresolved when another row on screen matches it', async () => {
  const terminal = new Terminal({ cols: 80, rows: 4, allowProposedApi: true })
  const write = (text: string) => new Promise<void>((done) => terminal.write(text, done))
  const read = createReplyFileLinkReader(
    () => ({
      agentType: 'codex',
      state: 'done',
      prompt: '',
      paneKey: 'tab:pane',
      updatedAt: 1,
      stateStartedAt: 1,
      stateHistory: [],
      lastAssistantMessage: '[PDF](./a.pdf) and [PDF](./b.pdf)'
    }),
    () => terminal.buffer.active
  )
  const row = '[4mPDF[24m and [4mPDF[24m'
  try {
    await write(`[?1049h• ${row}`)
    expect(read(1).map(({ parsed }) => parsed.pathText)).toEqual(['./a.pdf', './b.pdf'])

    // An older reply further up the screen shows the same row.
    await write(`[3;1H• ${row}`)
    expect(read(1)).toEqual([])
    expect(read(3)).toEqual([])
  } finally {
    terminal.dispose()
  }
})
