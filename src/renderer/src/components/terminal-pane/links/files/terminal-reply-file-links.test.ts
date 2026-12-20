import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { createReplyFileLinkReader } from './terminal-reply-file-links'

const ALT_SCREEN = '\x1b[?1049h\x1b[H'
const U_ON = '\x1b[4m'
const U_OFF = '\x1b[24m'

function u(label: string): string {
  return `${U_ON}${label}${U_OFF}`
}

async function renderAlternateScreen(lines: string[], cols = 80, rows = 24): Promise<Terminal> {
  const terminal = new Terminal({ cols, rows, allowProposedApi: true })
  await new Promise<void>((resolve) => {
    terminal.write(`${ALT_SCREEN}${lines.join('\r\n')}`, resolve)
  })
  return terminal
}

function makeStatus(
  lastAssistantMessage: string,
  lastCompletedAssistantMessage?: string
): AgentStatusEntry {
  return {
    agentType: 'codex',
    state: 'done',
    prompt: '',
    updatedAt: 1,
    stateStartedAt: 1,
    paneKey: 'tab-1:leaf-1',
    stateHistory: [],
    lastAssistantMessage,
    lastCompletedAssistantMessage,
    providerSession: { key: 'session_id', id: 'session-1', cwd: '/workspace/project' }
  }
}

describe('createReplyFileLinkReader', () => {
  it('resolves repeated link labels on the same line to their distinct targets', async () => {
    const message = '[PDF](./a.pdf) and [PDF](./b.pdf)'
    const terminal = await renderAlternateScreen([`${u('PDF')} and ${u('PDF')}`])
    const readLinks = createReplyFileLinkReader(
      () => makeStatus(message),
      () => terminal.buffer.active
    )

    const links = readLinks(1)
    expect(links.map((link) => ({ path: link.parsed.pathText, x: link.range.start.x }))).toEqual([
      { path: './a.pdf', x: 1 },
      { path: './b.pdf', x: 9 }
    ])
    expect(links.every((link) => link.isBufferValid())).toBe(true)
    terminal.dispose()
  })

  it('resolves repeated link labels across table rows and columns with box-drawing borders', async () => {
    const message = [
      '| Document | Draft | Final |',
      '| --- | --- | --- |',
      '| Spec A | [PDF](/docs/a-draft.pdf) | [PDF](/docs/a-final.pdf) |',
      '| Spec B | [PDF](/docs/b-draft.pdf) | [PDF](/docs/b-final.pdf) |'
    ].join('\n')
    const terminal = await renderAlternateScreen([
      'Codex header',
      `│ Spec A │ ${u('PDF')} │ ${u('PDF')} │`,
      '├────────┼─────┼─────┤',
      `│ Spec B │ ${u('PDF')} │ ${u('PDF')} │`,
      '› prompt'
    ])
    const readLinks = createReplyFileLinkReader(
      () => makeStatus(message),
      () => terminal.buffer.active
    )

    expect(readLinks(2).map((link) => link.parsed.pathText)).toEqual([
      '/docs/a-draft.pdf',
      '/docs/a-final.pdf'
    ])
    expect(readLinks(4).map((link) => link.parsed.pathText)).toEqual([
      '/docs/b-draft.pdf',
      '/docs/b-final.pdf'
    ])
    terminal.dispose()
  })

  it('resolves wrapped repeated link labels using surrounding context', async () => {
    const message = [
      '- First: [Download Full Report](./first.pdf)',
      '- Second: [Download Full Report](./second.pdf)'
    ].join('\n')
    const terminal = await renderAlternateScreen(
      [
        `• First: ${u('Download Full')}`,
        `${u('Report')}`,
        `• Second: ${u('Download Full')}`,
        `${u('Report')}`
      ],
      30,
      12
    )
    const readLinks = createReplyFileLinkReader(
      () => makeStatus(message),
      () => terminal.buffer.active
    )

    expect(readLinks(1).map((link) => link.parsed.pathText)).toEqual(['./first.pdf'])
    expect(readLinks(2).map((link) => link.parsed.pathText)).toEqual(['./first.pdf'])
    expect(readLinks(3).map((link) => link.parsed.pathText)).toEqual(['./second.pdf'])
    expect(readLinks(4).map((link) => link.parsed.pathText)).toEqual(['./second.pdf'])
    terminal.dispose()
  })

  it('refuses to guess when repeated labels are genuinely ambiguous after scrolling', async () => {
    const message = ['- [PDF](./a.pdf)', '- [PDF](./b.pdf)', '- [PDF](./c.pdf)'].join('\n')
    const terminal = await renderAlternateScreen([`• ${u('PDF')}`, `• ${u('PDF')}`])
    const readLinks = createReplyFileLinkReader(
      () => makeStatus(message),
      () => terminal.buffer.active
    )

    expect(readLinks(1)).toEqual([])
    expect(readLinks(2)).toEqual([])
    terminal.dispose()
  })

  it('keeps previous-turn links with the same label from opening the current reply file', async () => {
    const previousReply = 'Old report: [PDF](./old.pdf)'
    const message = 'New report: [PDF](./new.pdf)'
    const terminal = await renderAlternateScreen([
      `Old report: ${u('PDF')}`,
      `New report: ${u('PDF')}`
    ])
    const readLinks = createReplyFileLinkReader(
      () => makeStatus(message, previousReply),
      () => terminal.buffer.active
    )

    expect(readLinks(1)).toEqual([])
    expect(readLinks(2).map((link) => link.parsed.pathText)).toEqual(['./new.pdf'])
    terminal.dispose()
  })

  it('returns no link when previous and current turns share identical ambiguous context', async () => {
    const previousReply = 'Summary: [PDF](./old.pdf)'
    const message = 'Summary: [PDF](./new.pdf)'
    const terminal = await renderAlternateScreen([`Summary: ${u('PDF')}`, `Summary: ${u('PDF')}`])
    const readLinks = createReplyFileLinkReader(
      () => makeStatus(message, previousReply),
      () => terminal.buffer.active
    )

    expect(readLinks(1)).toEqual([])
    expect(readLinks(2)).toEqual([])
    terminal.dispose()
  })

  it('refuses bare repeated links when a bare previous-turn link shares the same label', async () => {
    const previousReply = '[PDF](./old.pdf)'
    const message = ['[PDF](./a.pdf)', '[PDF](./b.pdf)'].join('\n\n')
    const terminal = await renderAlternateScreen([u('PDF'), u('PDF'), u('PDF')])
    const readLinks = createReplyFileLinkReader(
      () => makeStatus(message, previousReply),
      () => terminal.buffer.active
    )

    expect(readLinks(1)).toEqual([])
    expect(readLinks(2)).toEqual([])
    expect(readLinks(3)).toEqual([])
    terminal.dispose()
  })
})
