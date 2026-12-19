import { describe, expect, it } from 'vitest'
import {
  composeAnnotatedMessageText,
  consumeSubmittedMobileAnnotations,
  createMobileNativeChatAnnotation,
  formatNativeChatAnnotations,
  isMobileAnnotationExemptCommandDraft,
  parseMobileNativeChatDraftAnnotations,
  removeMobileNativeChatAnnotation,
  restoreMobileAnnotations,
  updateMobileNativeChatAnnotation,
  type MobileNativeChatDraftAnnotation
} from './mobile-native-chat-annotations'
import {
  isSavedDraftKept,
  parseSavedDrafts,
  savedDraftsValue,
  type MobileNativeChatSavedDraft
} from '../drafts/mobile-native-chat-saved-drafts'

function note(
  id: string,
  quote: string,
  comment: string,
  createdAt = 1_000,
  updatedAt = createdAt,
  replyId?: string
): MobileNativeChatDraftAnnotation {
  return {
    id,
    quote,
    comment,
    ...(replyId ? { replyId } : {}),
    createdAt,
    updatedAt
  }
}

describe('mobile native chat annotations formatting (PR #33241 parity)', () => {
  it('formats a single passage annotation with empty composer text', () => {
    const notes = [note('a1', 'safe to run during deployment', 'Please verify no table locks.')]

    expect(formatNativeChatAnnotations(notes)).toBe(
      '> safe to run during deployment\n\nPlease verify no table locks.'
    )
    expect(composeAnnotatedMessageText('', notes)).toBe(
      '> safe to run during deployment\n\nPlease verify no table locks.'
    )
    expect(composeAnnotatedMessageText('   \n  ', notes)).toBe(
      '> safe to run during deployment\n\nPlease verify no table locks.'
    )
  })

  it('places composer prose before multiple quote-comment pairs separated by blank lines', () => {
    const notes = [
      note('a1', 'safe to run during deployment', '  Confirm no table lock.  '),
      note('a2', 'affects all workspaces', 'Scope this to the new runtime workspace.')
    ]

    expect(composeAnnotatedMessageText('  Apply these two adjustments:  ', notes)).toBe(
      [
        'Apply these two adjustments:',
        '> safe to run during deployment',
        'Confirm no table lock.',
        '> affects all workspaces',
        'Scope this to the new runtime workspace.'
      ].join('\n\n')
    )
  })

  it('quotes multiline passages including CRLF, blank lines, and Unicode line/paragraph separators', () => {
    const notes = [
      note(
        'a1',
        'first line\r\n\r\nsecond line\u2028third line\u2029fourth line',
        'Handle all four.'
      )
    ]

    expect(formatNativeChatAnnotations(notes)).toBe(
      '> first line\n>\n> second line\n> third line\n> fourth line\n\nHandle all four.'
    )
  })

  it('returns the raw composer text unchanged when there are no annotations', () => {
    expect(composeAnnotatedMessageText('  keep exact whitespace  ', [])).toBe(
      '  keep exact whitespace  '
    )
  })
})

describe('annotation mutations, atomic consumption, and rollback', () => {
  it('validates non-empty quote and comment on creation and bumps revision on same-ms edit', () => {
    expect(createMobileNativeChatAnnotation({ quote: '  ', comment: 'ok' })).toBeNull()
    expect(createMobileNativeChatAnnotation({ quote: 'ok', comment: '   ' })).toBeNull()

    const created = createMobileNativeChatAnnotation({
      quote: '  selected text  ',
      comment: '  tighten guard  ',
      replyId: '  reply-42  ',
      now: 5_000
    })
    expect(created).not.toBeNull()
    expect(created).toMatchObject({
      quote: 'selected text',
      comment: 'tighten guard',
      replyId: 'reply-42',
      createdAt: 5_000,
      updatedAt: 5_000
    })

    const updated = updateMobileNativeChatAnnotation([created!], created!.id, 'updated note', 5_000)
    expect(updated).toHaveLength(1)
    expect(updated[0]?.comment).toBe('updated note')
    expect(updated[0]?.updatedAt).toBe(5_001)
    expect(removeMobileNativeChatAnnotation(updated, created!.id)).toEqual([])
  })

  it('consumes only matching (id, updatedAt) revisions so concurrent edits and new notes survive', () => {
    const submitted = [note('a1', 'q1', 'v1', 100, 100), note('a2', 'q2', 'v1', 200, 200)]
    const current = [
      note('a1', 'q1', 'v2 edited mid-send', 100, 250),
      note('a2', 'q2', 'v1', 200, 200),
      note('a3', 'q3', 'added mid-send', 300, 300)
    ]

    expect(consumeSubmittedMobileAnnotations(current, submitted)).toEqual([
      note('a1', 'q1', 'v2 edited mid-send', 100, 250),
      note('a3', 'q3', 'added mid-send', 300, 300)
    ])
  })

  it('restores submitted notes in insertion order, deduplicates by id, and keeps newer local edits', () => {
    const a1v1 = note('a1', 'q1', 'v1', 100, 100)
    const a1v2 = note('a1', 'q1', 'v2', 100, 250)
    const a2 = note('a2', 'q2', 'c2', 200, 200)
    const a3 = note('a3', 'q3', 'c3', 300, 300)

    expect(restoreMobileAnnotations([], [a1v1, a2])).toEqual([a1v1, a2])
    expect(restoreMobileAnnotations([a3], [a1v1, a2])).toEqual([a1v1, a2, a3])
    expect(restoreMobileAnnotations([a1v2, a3], [a1v1, a2])).toEqual([a1v2, a2, a3])
    expect(restoreMobileAnnotations([a1v1, a2], [a1v1, a2])).toEqual([a1v1, a2])
  })
})

describe('saved draft parsing, persistence retention, and command exemption', () => {
  it('filters corrupt entries safely without breaking valid saved drafts', () => {
    const parsed = parseMobileNativeChatDraftAnnotations([
      null,
      'corrupt',
      { id: '', quote: 'q', comment: 'c', createdAt: 1, updatedAt: 1 },
      { id: 'bad-ts', quote: 'q', comment: 'c', createdAt: Number.NaN, updatedAt: 1 },
      { id: 'blank-comment', quote: 'q', comment: '   ', createdAt: 1, updatedAt: 1 },
      {
        id: 'ok-1',
        quote: '  keep this  ',
        comment: '  good note  ',
        replyId: '  msg-9  ',
        createdAt: 10,
        updatedAt: 20
      },
      { id: 'ok-1', quote: 'duplicate id', comment: 'ignored', createdAt: 30, updatedAt: 40 }
    ])

    expect(parsed).toEqual([note('ok-1', 'keep this', 'good note', 10, 20, 'msg-9')])
  })

  it('retains a saved draft that has only annotations and round-trips in-flight metadata', () => {
    const savedNote = note('n1', 'passage', 'fix edge case', 10, 10)
    const draft: MobileNativeChatSavedDraft = {
      text: '',
      skills: [],
      images: [],
      files: [],
      annotations: [savedNote],
      inFlight: [
        {
          id: 'send-1',
          kind: 'structured',
          text: '> passage\n\nfix edge case',
          composerText: '',
          annotations: [savedNote],
          skills: [],
          images: [],
          files: [],
          sessionId: 'sess-1',
          normalizedText: '> passage\n\nfix edge case',
          baselineTailMessageId: null
        }
      ]
    }

    expect(isSavedDraftKept({ ...draft, inFlight: [] })).toBe(true)

    const encoded = savedDraftsValue(new Map([['tab-1', draft]]))
    const restored = parseSavedDrafts(encoded)
    expect(restored.get('tab-1')?.annotations).toEqual([savedNote])
    expect(restored.get('tab-1')?.inFlight[0]?.composerText).toBe('')
    expect(restored.get('tab-1')?.inFlight[0]?.annotations).toEqual([savedNote])
  })

  it('exempts explicit slash commands but not picked skills or normal prose', () => {
    expect(isMobileAnnotationExemptCommandDraft('/compact', null)).toBe(true)
    expect(isMobileAnnotationExemptCommandDraft('  /clear', null)).toBe(true)
    expect(isMobileAnnotationExemptCommandDraft('/my-skill apply', '/my-skill')).toBe(false)
    expect(isMobileAnnotationExemptCommandDraft('Please check these points', null)).toBe(false)
    expect(isMobileAnnotationExemptCommandDraft('', null)).toBe(false)
  })
})
