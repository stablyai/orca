import type { IBuffer, IBufferCell, IBufferLine } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { createReplyFileLinkReader } from './terminal-reply-file-links'

type CellSpec = {
  char: string
  underline: boolean
  oscLink: boolean
}

type ExtendedBufferCell = IBufferCell & {
  hasExtendedAttrs?: () => boolean
  extended?: { urlId: number }
}

function makeCell(spec: CellSpec): ExtendedBufferCell {
  const cell: ExtendedBufferCell = {
    getWidth: () => 1,
    getChars: () => spec.char,
    getCode: () => (spec.char ? spec.char.charCodeAt(0) : 0),
    getFgColorMode: () => 0,
    getBgColorMode: () => 0,
    getFgColor: () => 0,
    getBgColor: () => 0,
    isBold: () => 0,
    isItalic: () => 0,
    isDim: () => 0,
    isUnderline: () => (spec.underline ? 1 : 0),
    isBlink: () => 0,
    isInverse: () => 0,
    isInvisible: () => 0,
    isStrikethrough: () => 0,
    isOverline: () => 0,
    isFgRGB: () => false,
    isBgRGB: () => false,
    isFgPalette: () => false,
    isBgPalette: () => false,
    isFgDefault: () => true,
    isBgDefault: () => true,
    isAttributeDefault: () => !spec.underline,
    getUnderlineStyle: () => (spec.underline ? 1 : 0),
    getUnderlineColor: () => 0,
    getUnderlineColorMode: () => 0,
    isUnderlineColorRGB: () => false,
    isUnderlineColorPalette: () => false,
    isUnderlineColorDefault: () => true,
    attributesEquals: () => false
  }
  if (spec.oscLink) {
    cell.hasExtendedAttrs = () => true
    cell.extended = { urlId: 1 }
  }
  return cell
}

function makeBufferLine(marked: string): IBufferLine {
  const cells: ExtendedBufferCell[] = []
  let underline = false
  let oscLink = false
  let text = ''
  for (let i = 0; i < marked.length; i++) {
    if (marked.startsWith('<u>', i)) {
      underline = true
      i += 2
      continue
    }
    if (marked.startsWith('</u>', i)) {
      underline = false
      i += 3
      continue
    }
    if (marked.startsWith('<o>', i)) {
      underline = true
      oscLink = true
      i += 2
      continue
    }
    if (marked.startsWith('</o>', i)) {
      underline = false
      oscLink = false
      i += 3
      continue
    }
    const char = marked[i]
    text += char
    cells.push(makeCell({ char, underline, oscLink }))
  }
  return {
    isWrapped: false,
    length: cells.length,
    getCell: (x: number) => cells[x],
    translateToString: (trimRight = false, startColumn = 0, endColumn = text.length) => {
      const slice = text.slice(startColumn, endColumn)
      return trimRight ? slice.trimEnd() : slice
    }
  }
}

function makeBuffer(rows: string[], type: 'alternate' | 'normal' = 'alternate'): IBuffer {
  const lines = rows.map(makeBufferLine)
  const nullCell = makeCell({ char: '', underline: false, oscLink: false })
  return {
    type,
    cursorY: 0,
    cursorX: 0,
    viewportY: 0,
    baseY: 0,
    length: lines.length,
    getLine: (y: number) => lines[y],
    getNullCell: () => nullCell
  }
}

function makeStatus(
  message: string,
  options?: {
    previousReply?: string
    cwd?: string
    agentType?: AgentStatusEntry['agentType']
  }
): AgentStatusEntry {
  return {
    state: 'done',
    prompt: '',
    updatedAt: 0,
    stateStartedAt: 0,
    paneKey: 'tab-1:leaf-1',
    stateHistory: [],
    agentType: options?.agentType ?? 'codex',
    lastAssistantMessage: message,
    lastCompletedAssistantMessage: options?.previousReply,
    providerSession: { id: 'codex-session-1', cwd: options?.cwd ?? '/repo' }
  }
}

describe('createReplyFileLinkReader', () => {
  it('disambiguates inline identical labels with relative paths (#74831)', () => {
    const status = makeStatus('[PDF](./a.pdf) and [PDF](./b.pdf)')
    const buffer = makeBuffer(['• <u>PDF</u> and <u>PDF</u>'])
    const readLinks = createReplyFileLinkReader(
      () => status,
      () => buffer
    )

    const links = readLinks(1)
    expect(links.map((link) => link.parsed.pathText)).toEqual(['./a.pdf', './b.pdf'])
    expect(links.map((link) => link.parsed.displayText)).toEqual(['PDF', 'PDF'])
  })

  it('disambiguates identical labels with Windows and POSIX absolute paths', () => {
    const winStatus = makeStatus('[PDF](C:/reports/a.pdf) and [PDF](C:/reports/b.pdf)')
    const winBuffer = makeBuffer(['• <u>PDF</u> and <u>PDF</u>'])
    const readWinLinks = createReplyFileLinkReader(
      () => winStatus,
      () => winBuffer
    )
    expect(readWinLinks(1).map((link) => link.parsed.pathText)).toEqual([
      'C:/reports/a.pdf',
      'C:/reports/b.pdf'
    ])

    const posixStatus = makeStatus('[PDF](/tmp/a.pdf) and [PDF](/tmp/b.pdf)')
    const posixBuffer = makeBuffer(['• <u>PDF</u> and <u>PDF</u>'])
    const readPosixLinks = createReplyFileLinkReader(
      () => posixStatus,
      () => posixBuffer
    )
    expect(readPosixLinks(1).map((link) => link.parsed.pathText)).toEqual([
      '/tmp/a.pdf',
      '/tmp/b.pdf'
    ])
  })

  it('disambiguates repeated labels in box-drawn, space-aligned, multi-link, and scrolled Markdown tables', () => {
    const tableMessage = [
      '| Report | Link |',
      '| --- | --- |',
      '| Q1 Summary | [PDF](./q1.pdf) |',
      '| Q2 Summary | [PDF](./q2.pdf) |'
    ].join('\n')
    const status = makeStatus(tableMessage)

    const boxedBuffer = makeBuffer([
      '┌────────────┬─────┐',
      '│ Report     │ Link│',
      '├────────────┼─────┤',
      '│ Q1 Summary │ <u>PDF</u> │',
      '│ Q2 Summary │ <u>PDF</u> │',
      '└────────────┴─────┘'
    ])
    const readBoxed = createReplyFileLinkReader(
      () => status,
      () => boxedBuffer
    )
    expect(readBoxed(4).map((link) => link.parsed.pathText)).toEqual(['./q1.pdf'])
    expect(readBoxed(5).map((link) => link.parsed.pathText)).toEqual(['./q2.pdf'])

    const spaceAlignedBuffer = makeBuffer([
      'Report       Link',
      'Q1 Summary   <u>PDF</u>',
      'Q2 Summary   <u>PDF</u>'
    ])
    const readAligned = createReplyFileLinkReader(
      () => status,
      () => spaceAlignedBuffer
    )
    expect(readAligned(2).map((link) => link.parsed.pathText)).toEqual(['./q1.pdf'])
    expect(readAligned(3).map((link) => link.parsed.pathText)).toEqual(['./q2.pdf'])

    const scrolledBuffer = makeBuffer(['│ Q2 Summary │ <u>PDF</u> │'])
    const readScrolled = createReplyFileLinkReader(
      () => status,
      () => scrolledBuffer
    )
    expect(readScrolled(1).map((link) => link.parsed.pathText)).toEqual(['./q2.pdf'])

    const sameRowMessage = [
      '| Quarter | English | Chinese |',
      '| --- | --- | --- |',
      '| Q1 | [PDF](./q1-en.pdf) | [PDF](./q1-zh.pdf) |'
    ].join('\n')
    const sameRowStatus = makeStatus(sameRowMessage)
    const sameRowBuffer = makeBuffer([
      '│ Quarter │ English │ Chinese │',
      '├─────────┼─────────┼─────────┤',
      '│ Q1      │ <u>PDF</u>     │ <u>PDF</u>     │'
    ])
    const readSameRow = createReplyFileLinkReader(
      () => sameRowStatus,
      () => sameRowBuffer
    )
    expect(readSameRow(3).map((link) => link.parsed.pathText)).toEqual([
      './q1-en.pdf',
      './q1-zh.pdf'
    ])
  })

  it('disambiguates identical table rows under different headings via document context', () => {
    const message = [
      '## Alpha',
      '| Item | Link |',
      '| --- | --- |',
      '| Summary | [PDF](./alpha.pdf) |',
      '',
      '## Beta',
      '| Item | Link |',
      '| --- | --- |',
      '| Summary | [PDF](./beta.pdf) |'
    ].join('\n')
    const status = makeStatus(message)
    const buffer = makeBuffer([
      'Alpha',
      '│ Item    │ Link │',
      '├─────────┼──────┤',
      '│ Summary │ <u>PDF</u>  │',
      '',
      'Beta',
      '│ Item    │ Link │',
      '├─────────┼──────┤',
      '│ Summary │ <u>PDF</u>  │'
    ])
    const readLinks = createReplyFileLinkReader(
      () => status,
      () => buffer
    )
    expect(readLinks(4).map((link) => link.parsed.pathText)).toEqual(['./alpha.pdf'])
    expect(readLinks(9).map((link) => link.parsed.pathText)).toEqual(['./beta.pdf'])
  })

  it('resolves uniquely wrapped table cells via Tier 3 and fails closed on ambiguous truncated prefixes', () => {
    const uniqueMessage = [
      '| Report | Link |',
      '| --- | --- |',
      '| First report details | [PDF](./first.pdf) |',
      '| Second report details | [PDF](./second.pdf) |'
    ].join('\n')
    const uniqueStatus = makeStatus(uniqueMessage)
    const uniqueBuffer = makeBuffer([
      '│ First report   │ <u>PDF</u> │',
      '│ details        │     │',
      '│ Second report  │ <u>PDF</u> │',
      '│ details        │     │'
    ])
    const readUnique = createReplyFileLinkReader(
      () => uniqueStatus,
      () => uniqueBuffer
    )
    expect(readUnique(1).map((link) => link.parsed.pathText)).toEqual(['./first.pdf'])
    expect(readUnique(3).map((link) => link.parsed.pathText)).toEqual(['./second.pdf'])

    const ambiguousMessage = [
      '| Report | Link |',
      '| --- | --- |',
      '| Report A | [PDF](./a.pdf) |',
      '| Report B | [PDF](./b.pdf) |'
    ].join('\n')
    const ambiguousStatus = makeStatus(ambiguousMessage)
    const ambiguousBuffer = makeBuffer([
      '│ Report   │ <u>PDF</u> │',
      '│ A        │     │',
      '│ Report   │ <u>PDF</u> │',
      '│ B        │     │'
    ])
    const readAmbiguous = createReplyFileLinkReader(
      () => ambiguousStatus,
      () => ambiguousBuffer
    )
    expect(readAmbiguous(1)).toEqual([])
    expect(readAmbiguous(3)).toEqual([])
  })

  it('disambiguates repeated labels in bullet lists and numbered lists', () => {
    const bulletStatus = makeStatus('- Alpha: [Download](./a.pdf)\n- Beta: [Download](./b.pdf)')
    const bulletBuffer = makeBuffer(['• Alpha: <u>Download</u>', '• Beta: <u>Download</u>'])
    const readBullet = createReplyFileLinkReader(
      () => bulletStatus,
      () => bulletBuffer
    )
    expect(readBullet(1).map((link) => link.parsed.pathText)).toEqual(['./a.pdf'])
    expect(readBullet(2).map((link) => link.parsed.pathText)).toEqual(['./b.pdf'])

    const numberedStatus = makeStatus('1. [PDF](./a.pdf)\n2. [PDF](./b.pdf)')
    const numberedBuffer = makeBuffer(['1. <u>PDF</u>', '2. <u>PDF</u>'])
    const readNumbered = createReplyFileLinkReader(
      () => numberedStatus,
      () => numberedBuffer
    )
    expect(readNumbered(1).map((link) => link.parsed.pathText)).toEqual(['./a.pdf'])
    expect(readNumbered(2).map((link) => link.parsed.pathText)).toEqual(['./b.pdf'])
  })

  it('disambiguates wrapped paragraphs and multi-row wrapped repeated link labels from either row', () => {
    const message = [
      'First summary introduces [Download Full Report](./a.pdf) for review.',
      '',
      'Second summary introduces [Download Full Report](./b.pdf) for review.'
    ].join('\n')
    const status = makeStatus(message)
    const buffer = makeBuffer([
      '• First summary introduces',
      '  <u>Download Full</u>',
      '  <u>Report</u> for review.',
      '',
      '  Second summary introduces',
      '  <u>Download Full</u>',
      '  <u>Report</u> for review.'
    ])
    const readLinks = createReplyFileLinkReader(
      () => status,
      () => buffer
    )

    expect(readLinks(2).map((link) => link.parsed.pathText)).toEqual(['./a.pdf'])
    expect(readLinks(3).map((link) => link.parsed.pathText)).toEqual(['./a.pdf'])
    expect(readLinks(6).map((link) => link.parsed.pathText)).toEqual(['./b.pdf'])
    expect(readLinks(7).map((link) => link.parsed.pathText)).toEqual(['./b.pdf'])
  })

  it('disambiguates separate bare paragraphs when both are visible and fails closed when one scrolls off', () => {
    const status = makeStatus('[PDF](./a.pdf)\n\n[PDF](./b.pdf)')

    const bothVisible = makeBuffer(['• <u>PDF</u>', '', '  <u>PDF</u>'])
    const readBoth = createReplyFileLinkReader(
      () => status,
      () => bothVisible
    )
    expect(readBoth(1).map((link) => link.parsed.pathText)).toEqual(['./a.pdf'])
    expect(readBoth(3).map((link) => link.parsed.pathText)).toEqual(['./b.pdf'])

    const scrolledOff = makeBuffer(['  <u>PDF</u>'])
    const readScrolled = createReplyFileLinkReader(
      () => status,
      () => scrolledOff
    )
    expect(readScrolled(1)).toEqual([])
  })

  it('protects against stale previous-turn links with distinct or identical conflicting contexts', () => {
    const distinctStatus = makeStatus('New A: [PDF](./a.pdf) and New B: [PDF](./b.pdf)', {
      previousReply: 'Old: [PDF](./old.pdf)'
    })
    const distinctBuffer = makeBuffer([
      '• Old: <u>PDF</u>',
      '• New A: <u>PDF</u> and New B: <u>PDF</u>'
    ])
    const readDistinct = createReplyFileLinkReader(
      () => distinctStatus,
      () => distinctBuffer
    )
    expect(readDistinct(1)).toEqual([])
    expect(readDistinct(2).map((link) => link.parsed.pathText)).toEqual(['./a.pdf', './b.pdf'])

    const conflictingStatus = makeStatus('Report: [PDF](./new.pdf)', {
      previousReply: 'Report: [PDF](./old.pdf)'
    })
    const conflictingBuffer = makeBuffer(['• Report: <u>PDF</u>', '• Report: <u>PDF</u>'])
    const readConflicting = createReplyFileLinkReader(
      () => conflictingStatus,
      () => conflictingBuffer
    )
    expect(readConflicting(1)).toEqual([])
    expect(readConflicting(2)).toEqual([])
  })

  it('invalidates isBufferValid when the buffer scrolls to a different row context', () => {
    const status = makeStatus(
      [
        '| Report | Link |',
        '| --- | --- |',
        '| Q1 | [PDF](./q1.pdf) |',
        '| Q2 | [PDF](./q2.pdf) |'
      ].join('\n')
    )
    const rows = ['│ Q1 │ <u>PDF</u> │', '│ Q2 │ <u>PDF</u> │']
    let lines = rows.map(makeBufferLine)
    const nullCell = makeCell({ char: '', underline: false, oscLink: false })
    const buffer: IBuffer = {
      type: 'alternate',
      cursorY: 0,
      cursorX: 0,
      viewportY: 0,
      baseY: 0,
      get length() {
        return lines.length
      },
      getLine: (y: number) => lines[y],
      getNullCell: () => nullCell
    }
    const readLinks = createReplyFileLinkReader(
      () => status,
      () => buffer
    )

    const [firstLink] = readLinks(1)
    expect(firstLink?.parsed.pathText).toBe('./q1.pdf')
    expect(firstLink?.isBufferValid()).toBe(true)

    lines = [makeBufferLine('│ Q2 │ <u>PDF</u> │')]
    expect(firstLink?.isBufferValid()).toBe(false)
  })

  it('preserves unique-label fast path, OSC-8 exclusion, non-alternate buffer exclusion, and invalid/UNC href filtering', () => {
    const status = makeStatus(
      [
        'Open [Readme](./README.md),',
        '[Anchor](#section),',
        '[Query](./doc.md?v=1),',
        '[Unc](//server/share/a.txt),',
        '[OscLink](./osc.md).'
      ].join(' ')
    )
    const alternateBuffer = makeBuffer([
      '• Open <u>Readme</u>, <u>Anchor</u>, <u>Query</u>, <u>Unc</u>, <o>OscLink</o>.'
    ])
    const readAlternate = createReplyFileLinkReader(
      () => status,
      () => alternateBuffer
    )
    expect(readAlternate(1).map((link) => link.parsed.pathText)).toEqual(['./README.md'])

    const normalBuffer = makeBuffer(['• Open <u>Readme</u>.'], 'normal')
    const readNormal = createReplyFileLinkReader(
      () => status,
      () => normalBuffer
    )
    expect(readNormal(1)).toEqual([])
  })
})
