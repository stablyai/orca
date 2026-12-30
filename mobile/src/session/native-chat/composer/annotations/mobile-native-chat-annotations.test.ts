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
import { fitSavedDrafts } from '../drafts/mobile-native-chat-saved-draft-fit'
import {
  buildMobileNativeChatSavedDraft,
  isSavedDraftKept,
  parseSavedDrafts,
  savedDraftsValue,
  type MobileNativeChatSavedDraft
} from '../drafts/mobile-native-chat-saved-drafts'
import {
  buildMobileNativeChatSavedTabAnnotations,
  fitSavedAnnotations,
  isSavedAnnotationsValue,
  MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION,
  parseSavedAnnotations,
  savedAnnotationsValue
} from './mobile-native-chat-saved-annotations'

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
    expect(restoreMobileAnnotations([a2], [a1v1, a2], new Set(['a1']))).toEqual([a2])
    expect(restoreMobileAnnotations([], [a1v1, a2], new Set(['a1', 'a2']))).toEqual([])
  })

  it('strips Unicode hidden prompt characters across creation, update, parse, and composition boundaries', () => {
    const hiddenTag = '\u{E0069}\u{E0067}\u{E006E}\u{E006F}\u{E0072}\u{E0065}'
    const created = createMobileNativeChatAnnotation({
      quote: `safe${hiddenTag} passage`,
      comment: `check\u200B this\u202E note`,
      now: 1_000
    })
    expect(created).not.toBeNull()
    expect(created?.quote).toBe('safe passage')
    expect(created?.comment).toBe('check this note')

    const updated = updateMobileNativeChatAnnotation(
      [created!],
      created!.id,
      `clean\u200B${hiddenTag} edit`,
      2_000
    )
    expect(updated[0]?.comment).toBe('clean edit')

    // Reject entries that become empty once hidden characters are stripped.
    expect(createMobileNativeChatAnnotation({ quote: hiddenTag, comment: 'ok' })).toBeNull()
    expect(createMobileNativeChatAnnotation({ quote: 'ok', comment: '\u200B\u202E' })).toBeNull()

    const parsed = parseMobileNativeChatDraftAnnotations([
      {
        id: 'h1',
        quote: `quoted${hiddenTag}`,
        comment: `comment\u200B`,
        createdAt: 1,
        updatedAt: 2
      },
      { id: 'h2', quote: hiddenTag, comment: 'empty quote', createdAt: 1, updatedAt: 2 }
    ])
    expect(parsed).toEqual([note('h1', 'quoted', 'comment', 1, 2)])

    expect(
      formatNativeChatAnnotations([{ quote: `raw${hiddenTag} text`, comment: `note\u200B` }])
    ).toBe('> raw text\n\nnote')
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

  it('keeps main saved drafts free of annotations and round-trips annotations in their versioned slot', () => {
    const savedNote = note('n1', 'passage', 'fix edge case', 10, 10)
    const mainDraft = buildMobileNativeChatSavedDraft({
      text: '',
      skills: [],
      images: [],
      files: [],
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
      ],
      queued: []
    })
    expect(mainDraft).not.toBeNull()
    const encodedMain = savedDraftsValue(new Map([['tab-1', mainDraft!]]))
    expect(encodedMain).not.toHaveProperty('chatDrafts.tab-1.annotations')
    expect(encodedMain).not.toHaveProperty('chatDrafts.tab-1.inFlight.0.annotations')
    expect(encodedMain).not.toHaveProperty('chatDrafts.tab-1.inFlight.0.composerText')

    const emptyMain: MobileNativeChatSavedDraft = {
      text: '',
      skills: [],
      images: [],
      files: [],
      inFlight: []
    }
    expect(isSavedDraftKept(emptyMain)).toBe(false)
    expect(parseSavedDrafts(encodedMain).get('tab-1')?.inFlight[0]?.id).toBe('send-1')

    const tabAnnotations = buildMobileNativeChatSavedTabAnnotations({
      annotations: [savedNote, note('n2', 'other', 'second', 20, 20)],
      inFlight: [{ id: 'send-1', composerText: '', annotations: [savedNote] }]
    })
    expect(tabAnnotations).toEqual({
      annotations: [note('n2', 'other', 'second', 20, 20)],
      inFlight: [{ id: 'send-1', composerText: '', annotations: [savedNote] }]
    })
    const encodedAnnotations = savedAnnotationsValue(new Map([['tab-1', tabAnnotations!]]))
    expect(encodedAnnotations).toMatchObject({ v: MOBILE_NATIVE_CHAT_SAVED_ANNOTATIONS_VERSION })
    const restored = parseSavedAnnotations(encodedAnnotations)
    expect(restored.get('tab-1')).toEqual(tabAnnotations)

    expect(isSavedAnnotationsValue({ v: 2, tabs: {} })).toBe(false)
    expect(isSavedAnnotationsValue({ v: 1, tabs: {} })).toBe(true)

    const big = new Map([
      [
        'tab-a',
        {
          annotations: [
            note('a1', 'q1', 'x'.repeat(200), 1, 1),
            note('a2', 'q2', 'y'.repeat(200), 2, 2)
          ]
        }
      ],
      ['tab-b', { annotations: [note('b1', 'q3', 'small', 3, 3)] }]
    ])
    const fittedJson = fitSavedAnnotations(
      savedAnnotationsValue(big),
      (v) => (v === null ? null : JSON.stringify(v)),
      (raw) => (raw?.length ?? 0) <= 450
    )
    expect(fittedJson).not.toBeNull()
    expect(fittedJson!.length).toBeLessThanOrEqual(450)
    const fitted = parseSavedAnnotations(JSON.parse(fittedJson!))
    expect(fitted.get('tab-a')?.annotations).toHaveLength(1)
    expect(fitted.get('tab-b')?.annotations).toEqual([note('b1', 'q3', 'small', 3, 3)])

    // Two-phase fit: earlier tab filling the 16 KiB legacy cap must not drop a later tab's in-flight metadata.
    const cap = 16 * 1024
    const fillerNotes = Array.from({ length: 16 }, (_, idx) =>
      note(
        `fill-${idx}`,
        `quote-${idx} ${'q'.repeat(600)}`,
        `comment-${idx} ${'c'.repeat(600)}`,
        idx,
        idx
      )
    )
    const inFlightNote = note('if-1', 'important passage', 'do not lose in-flight metadata', 99, 99)
    const crowded = new Map([
      ['tab-drafts', { annotations: fillerNotes }],
      [
        'tab-inflight',
        {
          annotations: [],
          inFlight: [{ id: 'send-priority', composerText: 'prose', annotations: [inFlightNote] }]
        }
      ]
    ])
    const crowdedJson = fitSavedAnnotations(
      savedAnnotationsValue(crowded),
      (v) => (v === null ? null : JSON.stringify(v)),
      (raw) => (raw?.length ?? 0) <= cap
    )
    expect(crowdedJson).not.toBeNull()
    expect(crowdedJson!.length).toBeLessThanOrEqual(cap)
    const crowdedParsed = parseSavedAnnotations(JSON.parse(crowdedJson!))
    expect(crowdedParsed.get('tab-inflight')?.inFlight).toEqual([
      { id: 'send-priority', composerText: 'prose', annotations: [inFlightNote] }
    ])
    expect(crowdedParsed.get('tab-drafts')?.annotations.length ?? 0).toBeGreaterThan(0)
    expect(crowdedParsed.get('tab-drafts')?.annotations.length ?? 0).toBeLessThan(
      fillerNotes.length
    )
  })

  it('preserves unrelated ordinary drafts when an annotated queue would consume the row', () => {
    const value = {
      chatDrafts: {
        first: { text: '', queued: [{ text: 'x'.repeat(700), omitFromHistory: true }] },
        other: { text: 'plain'.repeat(100) }
      }
    }
    const fitted = fitSavedDrafts(value, JSON.stringify, (body) => body.length <= 1100).encoded
    expect(parseSavedDrafts(JSON.parse(fitted)).get('other')?.text).toBe('plain'.repeat(100))
  })

  it('exempts explicit slash commands but not picked skills or normal prose', () => {
    expect(isMobileAnnotationExemptCommandDraft('/compact', null)).toBe(true)
    expect(isMobileAnnotationExemptCommandDraft('  /clear', null)).toBe(true)
    expect(isMobileAnnotationExemptCommandDraft('/my-skill apply', '/my-skill')).toBe(false)
    expect(isMobileAnnotationExemptCommandDraft('Please check these points', null)).toBe(false)
    expect(isMobileAnnotationExemptCommandDraft('', null)).toBe(false)
  })
})
