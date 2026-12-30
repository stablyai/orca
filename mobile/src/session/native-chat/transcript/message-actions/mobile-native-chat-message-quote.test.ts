import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { parseMobileMarkdownTree } from '../../../../components/markdown/parsing/mobile-markdown-tree'
import { mobileMarkdownSourceLinesDataSet } from '../../../../components/markdown/mobile-markdown-blocks-marker'
import {
  applyMobileNativeChatQuoteToDraft,
  canQuoteMobileNativeChatMessage,
  extractSelectionPassage,
  isMobileNativeChatQuotableMessage,
  isOwnUserMessage,
  resolveInitialParagraphSelection,
  splitMessageParagraphs,
  userTextBlockOffsets
} from './mobile-native-chat-message-quote'

type QuoteRoleMessage = Pick<NativeChatMessage, 'role' | 'from'>

describe('mobile native chat own-message quote eligibility', () => {
  it('allows quoting own user messages and agent replies when composer is editable', () => {
    const own: QuoteRoleMessage = { role: 'user' }
    const reply: QuoteRoleMessage = { role: 'assistant' }

    expect(isOwnUserMessage(own)).toBe(true)
    expect(isMobileNativeChatQuotableMessage(own)).toBe(true)
    expect(isMobileNativeChatQuotableMessage(reply)).toBe(true)
    expect(
      canQuoteMobileNativeChatMessage({ message: own, text: 'My point', hasDraftEditor: true })
    ).toBe(true)
    expect(
      canQuoteMobileNativeChatMessage({ message: reply, text: 'Agent point', hasDraftEditor: true })
    ).toBe(true)
  })

  it('rejects peer agent messages, system rows, non-editable composers, and empty text', () => {
    const peer: QuoteRoleMessage = {
      role: 'user',
      from: { kind: 'agent', senders: [], orchestration: null }
    }
    const system: QuoteRoleMessage = { role: 'system' }
    const own: QuoteRoleMessage = { role: 'user' }

    expect(isOwnUserMessage(peer)).toBe(false)
    expect(isMobileNativeChatQuotableMessage(peer)).toBe(false)
    expect(isMobileNativeChatQuotableMessage(system)).toBe(false)
    expect(
      canQuoteMobileNativeChatMessage({ message: peer, text: 'Peer note', hasDraftEditor: true })
    ).toBe(false)
    expect(
      canQuoteMobileNativeChatMessage({ message: system, text: 'Connected', hasDraftEditor: true })
    ).toBe(false)
    expect(
      canQuoteMobileNativeChatMessage({ message: own, text: 'My point', hasDraftEditor: false })
    ).toBe(false)
    expect(canQuoteMobileNativeChatMessage({ message: own, text: '', hasDraftEditor: true })).toBe(
      false
    )
    expect(
      canQuoteMobileNativeChatMessage({ message: own, text: '   \n\t  ', hasDraftEditor: true })
    ).toBe(false)
  })
})

describe('splitMessageParagraphs', () => {
  it('splits single, multi-line, LF, CRLF, whitespace-blank, and Unicode paragraph breaks', () => {
    expect(splitMessageParagraphs('why is my deploy failing?')).toEqual([
      { index: 0, start: 0, end: 25, text: 'why is my deploy failing?' }
    ])

    expect(splitMessageParagraphs('Line one\nLine two')).toEqual([
      { index: 0, start: 0, end: 17, text: 'Line one\nLine two' }
    ])

    const lf = 'First paragraph.\n\nSecond paragraph.\n\n\nThird paragraph.'
    const lfSpans = splitMessageParagraphs(lf)
    expect(lfSpans.map((p) => p.text)).toEqual([
      'First paragraph.',
      'Second paragraph.',
      'Third paragraph.'
    ])
    for (const span of lfSpans) {
      expect(lf.slice(span.start, span.end)).toBe(span.text)
    }

    const crlf = '\r\n  One  \r\n \t \r\nTwo\u2029Three\r\n'
    const crlfSpans = splitMessageParagraphs(crlf)
    expect(crlfSpans.map((p) => p.text)).toEqual(['One', 'Two', 'Three'])
    for (const span of crlfSpans) {
      expect(crlf.slice(span.start, span.end)).toBe(span.text)
    }

    expect(splitMessageParagraphs('')).toEqual([])
    expect(splitMessageParagraphs('  \n\n\t  ')).toEqual([])
  })

  it('keeps blank lines inside fenced code blocks as one paragraph', () => {
    const message = [
      'Intro paragraph.',
      '',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```',
      '',
      'Closing question.'
    ].join('\n')

    const spans = splitMessageParagraphs(message)
    expect(spans.map((p) => p.text)).toEqual([
      'Intro paragraph.',
      '```ts\nconst a = 1\n\nconst b = 2\n```',
      'Closing question.'
    ])
    const tilde = 'Before.\n\n~~~\nline 1\n\nline 2\n~~~\n\nAfter.'
    expect(splitMessageParagraphs(tilde).map((p) => p.text)).toEqual([
      'Before.',
      '~~~\nline 1\n\nline 2\n~~~',
      'After.'
    ])
  })

  it('separates fenced code and ATX headings from adjacent prose without blank lines', () => {
    const fenced = 'Before\n```\ncode\n\nmore\n```\nAfter'
    const fencedSpans = splitMessageParagraphs(fenced)
    expect(fencedSpans.map((p) => p.text)).toEqual(['Before', '```\ncode\n\nmore\n```', 'After'])
    for (const span of fencedSpans) {
      expect(fenced.slice(span.start, span.end)).toBe(span.text)
    }

    const heading = '# Plan\nDeploy today.\n\nDo not deploy today.'
    const headingSpans = splitMessageParagraphs(heading)
    expect(headingSpans.map((p) => p.text)).toEqual([
      '# Plan',
      'Deploy today.',
      'Do not deploy today.'
    ])
    for (const span of headingSpans) {
      expect(heading.slice(span.start, span.end)).toBe(span.text)
    }
  })
})

describe('resolveInitialParagraphSelection', () => {
  const multi = [
    'First point about auth.',
    '',
    'Second point about **deploy.yaml** and `kubectl logs`.',
    '',
    'Third point about alerts.'
  ].join('\n')

  it('selects the pressed paragraph by index, disambiguates duplicates, and matches markdown text', () => {
    const second = resolveInitialParagraphSelection(multi, { paragraphIndex: 1 })
    expect(second).not.toBeNull()
    expect(multi.slice(second!.start, second!.end)).toBe(
      'Second point about **deploy.yaml** and `kubectl logs`.'
    )

    const dup = 'Same note.\n\nMiddle note.\n\nSame note.'
    const thirdDup = resolveInitialParagraphSelection(dup, {
      paragraphIndex: 2,
      pressedText: 'Same note.'
    })
    expect(thirdDup).toEqual({ start: 26, end: 36 })
    expect(dup.slice(thirdDup!.start, thirdDup!.end)).toBe('Same note.')

    // Rendered text omits markdown syntax and still matches even if index is absent or shifted.
    const byRenderedText = resolveInitialParagraphSelection(multi, {
      pressedText: 'Second point about deploy.yaml and kubectl logs.'
    })
    expect(byRenderedText).not.toBeNull()
    expect(multi.slice(byRenderedText!.start, byRenderedText!.end)).toBe(
      'Second point about **deploy.yaml** and `kubectl logs`.'
    )
  })

  it('prefers source line ranges and exact text matches over shifted substring matches', () => {
    const tightHeading = '# Plan\nDeploy today.\n\nDo not deploy today.'
    const tightByLines = resolveInitialParagraphSelection(tightHeading, {
      paragraphIndex: 1,
      pressedText: 'Deploy today.',
      sourceLines: { startLine: 1, endLine: 2 }
    })
    expect(tightHeading.slice(tightByLines!.start, tightByLines!.end)).toBe('Deploy today.')

    const looseHeading = '# Plan\n\nDeploy today.\n\nDo not deploy today.'
    const looseByLines = resolveInitialParagraphSelection(looseHeading, {
      paragraphIndex: 1,
      pressedText: 'Deploy today.',
      sourceLines: { startLine: 2, endLine: 3 }
    })
    expect(looseHeading.slice(looseByLines!.start, looseByLines!.end)).toBe('Deploy today.')

    // Even without sourceLines, exact text match beats a shifted substring match ("Target end").
    const shifted = 'Intro\n# Heading\n\nTarget\n\nTarget end'
    const exactMatch = resolveInitialParagraphSelection(shifted, {
      paragraphIndex: 3,
      pressedText: 'Target'
    })
    expect(shifted.slice(exactMatch!.start, exactMatch!.end)).toBe('Target')

    // Multi-block repeated text uses blockStartOffset to select the second block's occurrence.
    const repeatedMessage: Pick<NativeChatMessage, 'role' | 'blocks'> = {
      role: 'user',
      blocks: [
        { type: 'text', text: 'Same note.\n\nMiddle note.' },
        { type: 'text', text: '   ' },
        { type: 'text', text: 'Same note.' }
      ]
    }
    const multiBlockOffsets = userTextBlockOffsets(repeatedMessage, repeatedMessage.blocks)
    expect(multiBlockOffsets).toEqual([0, undefined, 26])
    const multiBlock = 'Same note.\n\nMiddle note.\n\nSame note.'
    const secondBlock = resolveInitialParagraphSelection(multiBlock, {
      paragraphIndex: 2,
      pressedText: 'Same note.',
      sourceLines: { startLine: 0, endLine: 1, blockStartOffset: multiBlockOffsets[2] }
    })
    expect(secondBlock).toEqual({ start: 26, end: 36 })

    // Sent-image prompt markers stripped from copy text shift later block offsets accurately
    // while omitting source offsets for blocks whose text changed.
    const withImageMessage: Pick<NativeChatMessage, 'role' | 'blocks'> = {
      role: 'user',
      blocks: [
        { type: 'image-ref', url: 'file:///tmp/pic.png', alt: 'pic' },
        { type: 'text', text: '[Image #1]\n\nFirst' },
        { type: 'text', text: 'Second paragraph that is long enough.' }
      ]
    }
    const textOnlyBlocks = withImageMessage.blocks.slice(1)
    const imageOffsets = userTextBlockOffsets(withImageMessage, textOnlyBlocks)
    expect(imageOffsets).toEqual([undefined, 7])
    const copyWithImage = 'First\n\nSecond paragraph that is long enough.'
    const secondAfterImage = resolveInitialParagraphSelection(copyWithImage, {
      paragraphIndex: 1,
      pressedText: 'Second paragraph that is long enough.',
      sourceLines: { startLine: 0, endLine: 1, blockStartOffset: imageOffsets[1] }
    })
    expect(copyWithImage.slice(secondAfterImage!.start, secondAfterImage!.end)).toBe(
      'Second paragraph that is long enough.'
    )

    // Parser source-line resolution breaks only on CR/LF (not U+2029), matching markdown-it token.map.
    const unicodeSep = 'Alpha\u2029Beta\u2029Gamma\n\nTarget'
    const resolvedTarget = resolveInitialParagraphSelection(unicodeSep, {
      pressedText: 'Target',
      sourceLines: { startLine: 2, endLine: 3, blockStartOffset: 0 }
    })
    expect(unicodeSep.slice(resolvedTarget!.start, resolvedTarget!.end)).toBe('Target')

    // Loose and tight lists resolve each pressed list item directly by source lines.
    const looseList = '- Alpha.\n\n- Beta.'
    const looseBeta = resolveInitialParagraphSelection(looseList, {
      pressedText: 'Beta.',
      sourceLines: { startLine: 2, endLine: 3 }
    })
    expect(looseList.slice(looseBeta!.start, looseBeta!.end)).toBe('- Beta.')

    const tightList = '- Alpha.\n- Beta.'
    const tightBeta = resolveInitialParagraphSelection(tightList, {
      pressedText: 'Beta.',
      sourceLines: { startLine: 1, endLine: 2 }
    })
    expect(tightList.slice(tightBeta!.start, tightBeta!.end)).toBe('- Beta.')
  })

  it('handles 20,000 unmatched opening brackets in linear time without stalling', () => {
    const huge = `First paragraph.\n\n${'['.repeat(20_000)}\n\nFinal target.`
    const startedAt = Date.now()
    const resolved = resolveInitialParagraphSelection(huge, {
      pressedText: 'Final target.'
    })
    const elapsedMs = Date.now() - startedAt

    expect(resolved).not.toBeNull()
    expect(huge.slice(resolved!.start, resolved!.end)).toBe('Final target.')
    expect(elapsedMs).toBeLessThan(200)
  })

  it('handles 20,000 spaces in non-table paragraphs in linear time without table-regex backtracking', () => {
    const spaces = `First\n${' '.repeat(20_000)}x\n\nTarget`
    const startedAt = Date.now()
    const resolved = resolveInitialParagraphSelection(spaces, {
      pressedText: 'Target'
    })
    const elapsedMs = Date.now() - startedAt

    expect(resolved).not.toBeNull()
    expect(spaces.slice(resolved!.start, resolved!.end)).toBe('Target')
    expect(elapsedMs).toBeLessThan(100)
  })

  it('maps real markdown-it token.map positions for tight/loose headings and list items', () => {
    const parseLines = (node?: {
      position?: { start?: { line?: number }; end?: { line?: number } }
    }) => {
      const raw = mobileMarkdownSourceLinesDataSet(node?.position)?.dataSet.nativeChatSourceLines
      const [startLine, endLine] = (raw ?? '').split(':').map(Number)
      return { startLine, endLine }
    }

    const tightHeading = '# Plan\nDeploy today.\n\nDo not deploy today.'
    const tightTree = parseMobileMarkdownTree(tightHeading, false, true)
    const tightTarget = resolveInitialParagraphSelection(tightHeading, {
      pressedText: 'Deploy today.',
      sourceLines: parseLines(tightTree.children[1])
    })
    expect(tightHeading.slice(tightTarget!.start, tightTarget!.end)).toBe('Deploy today.')

    const looseHeading = '# Plan\n\nDeploy today.\n\nDo not deploy today.'
    const looseTree = parseMobileMarkdownTree(looseHeading, false, true)
    const looseTarget = resolveInitialParagraphSelection(looseHeading, {
      pressedText: 'Deploy today.',
      sourceLines: parseLines(looseTree.children[1])
    })
    expect(looseHeading.slice(looseTarget!.start, looseTarget!.end)).toBe('Deploy today.')

    const looseList = '- Alpha.\n\n- Beta.'
    const looseListTree = parseMobileMarkdownTree(looseList, false, true)
    const listNode = looseListTree.children[0]
    const secondItem = listNode.type === 'list' ? listNode.children[1] : undefined
    const secondItemParagraph = secondItem?.children[0]
    const betaTarget = resolveInitialParagraphSelection(looseList, {
      pressedText: 'Beta.',
      sourceLines: parseLines(secondItemParagraph)
    })
    expect(looseList.slice(betaTarget!.start, betaTarget!.end)).toBe('- Beta.')

    // Tables carry parser token.map positions so pressing a cell selects the table directly.
    const listTableTrailing = '- A\n- B\n\n| H | V |\n| --- | --- |\n| M | 512Mi |\n\nTrailing.'
    const tableTree = parseMobileMarkdownTree(listTableTrailing, false, true)
    const tableNode = tableTree.children[1]
    const tableByLines = resolveInitialParagraphSelection(listTableTrailing, {
      paragraphIndex: 2,
      pressedText: 'HVM512Mi',
      sourceLines: parseLines(tableNode)
    })
    expect(listTableTrailing.slice(tableByLines!.start, tableByLines!.end)).toBe(
      '| H | V |\n| --- | --- |\n| M | 512Mi |'
    )

    // Even without sourceLines, unmarked table fallback matches the table instead of Trailing.
    const tableFallback = resolveInitialParagraphSelection(listTableTrailing, {
      paragraphIndex: 2,
      pressedText: 'HVM512Mi'
    })
    expect(listTableTrailing.slice(tableFallback!.start, tableFallback!.end)).toBe(
      '| H | V |\n| --- | --- |\n| M | 512Mi |'
    )

    // HTML-reparsed fragments must omit fragment-relative positions so pressing an HTML-wrapped table
    // does not map lines 0:3 onto "Intro.\n\n<div>".
    const htmlWrappedTable =
      'Intro.\n\n<div>\n| A | B |\n| --- | --- |\n| C | D |\n</div>\n\nAfter.'
    const htmlTree = parseMobileMarkdownTree(htmlWrappedTable, false, true)
    const reparsedTable = htmlTree.children.find((node) => node.type === 'table')
    expect(reparsedTable).toBeDefined()
    expect(reparsedTable?.position).toBeUndefined()
    const htmlTableRange = resolveInitialParagraphSelection(htmlWrappedTable, {
      paragraphIndex: 1,
      pressedText: 'ABCD'
    })
    expect(htmlWrappedTable.slice(htmlTableRange!.start, htmlTableRange!.end)).toBe(
      '<div>\n| A | B |\n| --- | --- |\n| C | D |\n</div>'
    )

    // Directly parsed math blocks keep source positions.
    const mathMsg = 'Intro.\n\n$$\nx + y\n$$\n\nAfter.'
    const mathTree = parseMobileMarkdownTree(mathMsg, false, true)
    const mathNode = mathTree.children[1]
    expect(String(mathNode?.type)).toBe('math')
    expect(mathNode?.position).toEqual({
      start: { line: 3, column: 1 },
      end: { line: 5, column: 1 }
    })
  })

  it('falls back to vertical ratio and then to the first non-empty paragraph', () => {
    const top = resolveInitialParagraphSelection(multi, { verticalRatio: 0.05 })
    const middle = resolveInitialParagraphSelection(multi, { verticalRatio: 0.5 })
    const bottom = resolveInitialParagraphSelection(multi, { verticalRatio: 0.95 })
    const noTarget = resolveInitialParagraphSelection(multi)

    expect(multi.slice(top!.start, top!.end)).toBe('First point about auth.')
    expect(multi.slice(middle!.start, middle!.end)).toBe(
      'Second point about **deploy.yaml** and `kubectl logs`.'
    )
    expect(multi.slice(bottom!.start, bottom!.end)).toBe('Third point about alerts.')
    expect(multi.slice(noTarget!.start, noTarget!.end)).toBe('First point about auth.')
    expect(resolveInitialParagraphSelection('   \n\n  ')).toBeNull()
  })
})

describe('extractSelectionPassage and applyMobileNativeChatQuoteToDraft', () => {
  it('supports widening from one paragraph across adjacent paragraphs', () => {
    const text = 'Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.'
    const spans = splitMessageParagraphs(text)
    const initial = resolveInitialParagraphSelection(text, { paragraphIndex: 1 })!

    expect(extractSelectionPassage(text, initial)).toBe('Beta paragraph.')

    const widenedForward = { start: initial.start, end: spans[2].end }
    expect(extractSelectionPassage(text, widenedForward)).toBe(
      'Beta paragraph.\n\nGamma paragraph.'
    )

    const widenedReversed = { start: spans[2].end, end: spans[0].start }
    expect(extractSelectionPassage(text, widenedReversed)).toBe(text)

    expect(extractSelectionPassage(text, { start: 5, end: 5 })).toBeNull()
  })

  it('appends quotes after existing draft, formats multi-paragraph quotes, and strips hidden chars', () => {
    expect(applyMobileNativeChatQuoteToDraft('', 'Beta paragraph.')).toBe('> Beta paragraph.\n\n')
    expect(applyMobileNativeChatQuoteToDraft('typed first', 'Beta paragraph.')).toBe(
      'typed first\n\n> Beta paragraph.\n\n'
    )
    expect(
      applyMobileNativeChatQuoteToDraft(
        'typed first\n\n> Agent reply\n\n',
        'Beta paragraph.\n\nGamma paragraph.'
      )
    ).toBe('typed first\n\n> Agent reply\n\n> Beta paragraph.\n>\n> Gamma paragraph.\n\n')

    // Zero-width space is stripped just like composer Quote tab and agent reply quoting.
    expect(applyMobileNativeChatQuoteToDraft('draft', 'clean\u200Btext')).toBe(
      'draft\n\n> cleantext\n\n'
    )
    expect(applyMobileNativeChatQuoteToDraft('keep me', '   ')).toBe('keep me')
  })
})
