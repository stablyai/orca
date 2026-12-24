import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportedLiveInputComposing } from '../../platform/text-input/live-input-composing-range'
import {
  buildTerminalLiveMirrorPayload,
  computeTerminalLiveMirrorStep
} from './terminal-live-preedit-mirror'
import {
  EMPTY_HIDDEN_FIELD_ORDER_STATE,
  resolveHiddenFieldOrderStep
} from './terminal-live-hidden-field-order'
import { getTerminalLiveSpecialKeyDecision } from './terminal-live-text-commit'

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 15; Redmi 15) AppleWebKit/537.36 Chrome/135.0 Mobile Safari/537.36'

function replayPtyBytes(payloads: readonly string[]): string {
  const chars: string[] = []
  for (const payload of payloads) {
    for (const ch of Array.from(payload)) {
      if (ch === '\x7f') {
        chars.pop()
      } else {
        chars.push(ch)
      }
    }
  }
  return chars.join('')
}

function runHiddenAndroidSequence(
  events: readonly {
    readonly rawText: string
    readonly selection: { readonly start: number; readonly end: number } | null
    readonly composing?: boolean
    readonly inputType?: string
  }[]
) {
  let order = EMPTY_HIDDEN_FIELD_ORDER_STATE
  let sent = ''
  const payloads: string[] = []
  const repairedValues: (string | null)[] = []
  let lastHeld = ''

  for (const event of events) {
    const orderStep = resolveHiddenFieldOrderStep(order, event)
    order = orderStep.state
    repairedValues.push(orderStep.repairedFieldText)
    const mirrorStep = computeTerminalLiveMirrorStep(sent, orderStep.logicalText, {
      commitHeld: false,
      composing: reportedLiveInputComposing(event.composing)
    })
    sent = mirrorStep.nextSentText
    lastHeld = mirrorStep.heldText
    const payload = buildTerminalLiveMirrorPayload(mirrorStep)
    if (payload.length > 0) {
      payloads.push(payload)
    }
  }

  return {
    payloads,
    ptyText: replayPtyBytes(payloads),
    sent,
    held: lastHeld,
    finalRaw: order.rawText,
    repairedValues
  }
}

describe('terminal live input Android IME order and commit invariants', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('commits Android CJK words immediately on isComposing=false while keeping ASCII echo and Hangul hold during active composition', () => {
    vi.stubGlobal('navigator', { userAgent: ANDROID_UA })

    // Explicit non-composing commit (insertText / compositionend) sends CJK with zero hold delay.
    expect(reportedLiveInputComposing(false)).toBe(false)
    expect(
      computeTerminalLiveMirrorStep('', '调研', {
        commitHeld: false,
        composing: reportedLiveInputComposing(false)
      })
    ).toEqual({
      eraseCount: 0,
      appendText: '调研',
      nextSentText: '调研',
      heldText: ''
    })

    // Active Latin composition still echoes per key; active Hangul composition still holds preedit.
    expect(reportedLiveInputComposing(true)).toBeUndefined()
    expect(
      computeTerminalLiveMirrorStep('/', '/t', {
        commitHeld: false,
        composing: reportedLiveInputComposing(true)
      })
    ).toEqual({
      eraseCount: 0,
      appendText: 't',
      nextSentText: '/t',
      heldText: ''
    })
    expect(
      computeTerminalLiveMirrorStep('', 'ㅎ', {
        commitHeld: false,
        composing: reportedLiveInputComposing(true)
      })
    ).toEqual({
      eraseCount: 0,
      appendText: '',
      nextSentText: '',
      heldText: 'ㅎ'
    })
  })

  it('keeps chronological order and zero backspaces when Android IME prepends CJK or Latin chunks at caret 0 of a hidden field', () => {
    vi.stubGlobal('navigator', { userAgent: ANDROID_UA })

    // Non-composing Pinyin commits (Baidu/Xiaomi/Sogou insertText) with caret snapped to 0.
    const pinyinDirect = runHiddenAndroidSequence([
      {
        rawText: '调研',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertText'
      },
      {
        rawText: '一下调研',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertText'
      },
      {
        rawText: '有没有调研一下',
        selection: { start: 0, end: 0 },
        composing: false,
        inputType: 'insertText'
      }
    ])
    expect(pinyinDirect.payloads).toEqual(['调研', '一下', '有没有'])
    expect(pinyinDirect.ptyText).toBe('调研一下有没有')
    expect(pinyinDirect.held).toBe('')
    expect(pinyinDirect.finalRaw).toBe('调研一下有没有')

    // Composing Pinyin (Gboard) prepended at 0: never rewrites DOM mid-composition, repairs on compositionend.
    const pinyinComposing = runHiddenAndroidSequence([
      {
        rawText: '调研',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'y调研',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'yi调研',
        selection: { start: 2, end: 2 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: '一下调研',
        selection: { start: 2, end: 2 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: '一下调研',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertCompositionText'
      }
    ])
    expect(pinyinComposing.ptyText).toBe('调研一下')
    expect(pinyinComposing.held).toBe('')
    expect(pinyinComposing.repairedValues).toEqual([null, null, null, null, '调研一下'])
    expect(pinyinComposing.finalRaw).toBe('调研一下')

    // Predictive Latin keyboard prepending every letter at 0 (tes -> never arrives as set).
    const latinPredictive = runHiddenAndroidSequence([
      {
        rawText: 't',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'et',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'set',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'set',
        selection: { start: 1, end: 1 },
        composing: false,
        inputType: 'insertCompositionText'
      }
    ])
    expect(latinPredictive.payloads).toEqual(['t', 'e', 's'])
    expect(latinPredictive.ptyText).toBe('tes')
    expect(latinPredictive.repairedValues).toEqual([null, null, null, 'tes'])

    // Backspace after repeated caret-0 prepends trims logical tail instead of reversing prefix.
    const multiPrependDelete = runHiddenAndroidSequence([
      {
        rawText: 't',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'et',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'set',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'tset',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'set',
        selection: { start: 0, end: 0 },
        composing: true,
        inputType: 'deleteContentBackward'
      },
      {
        rawText: 'set',
        selection: { start: 0, end: 0 },
        composing: false
      }
    ])
    expect(multiPrependDelete.ptyText).toBe('tes')
    expect(multiPrependDelete.finalRaw).toBe('tes')

    // Non-zero insertion after repeated prepends appends to logical text instead of reversing.
    const multiPrependInsert = runHiddenAndroidSequence([
      {
        rawText: '调研',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertText'
      },
      {
        rawText: 'a调研',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'ba调研',
        selection: { start: 1, end: 1 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'bca调研',
        selection: { start: 2, end: 2 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'bca调研',
        selection: { start: 2, end: 2 },
        composing: true,
        inputType: 'insertReplacementText'
      },
      {
        rawText: 'BCa调研',
        selection: { start: 2, end: 2 },
        composing: true,
        inputType: 'insertReplacementText'
      },
      {
        rawText: 'BCa调二调研',
        selection: { start: 5, end: 5 },
        composing: true,
        inputType: 'insertCompositionText'
      },
      {
        rawText: 'BCa调二调研',
        selection: { start: 5, end: 5 },
        composing: false
      }
    ])
    expect(multiPrependInsert.ptyText).toBe('调研aBC调二')
    expect(multiPrependInsert.finalRaw).toBe('调研aBC调二')
  })

  it('does not reorder legitimate autocorrect prefixes or repeated words', () => {
    vi.stubGlobal('navigator', { userAgent: ANDROID_UA })

    // Whole-word autocorrect "at" -> "cat" leaves caret at field end (3), not at inserted length (1).
    const autocorrect = runHiddenAndroidSequence([
      { rawText: 'at', selection: { start: 2, end: 2 }, composing: false, inputType: 'insertText' },
      {
        rawText: 'cat',
        selection: { start: 3, end: 3 },
        composing: false,
        inputType: 'insertReplacementText'
      }
    ])
    expect(autocorrect.ptyText).toBe('cat')
    expect(autocorrect.repairedValues).toEqual([null, null])

    // Repeated word appended at field end is not flagged as a prepend.
    const repeated = runHiddenAndroidSequence([
      {
        rawText: '调研',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertText'
      },
      {
        rawText: '调研调研',
        selection: { start: 4, end: 4 },
        composing: false,
        inputType: 'insertText'
      }
    ])
    expect(repeated.payloads).toEqual(['调研', '调研'])
    expect(repeated.repairedValues).toEqual([null, null])

    // Repeated word prepended at caret 0 repairs caret to end so the next word stays in order.
    const repeatedAtZero = runHiddenAndroidSequence([
      {
        rawText: '调研',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertText'
      },
      {
        rawText: '调研调研',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertText'
      },
      {
        rawText: '调研调研一下',
        selection: { start: 6, end: 6 },
        composing: false,
        inputType: 'insertText'
      }
    ])
    expect(repeatedAtZero.payloads).toEqual(['调研', '调研', '一下'])
    expect(repeatedAtZero.repairedValues).toEqual([null, '调研调研', null])

    // Paired brackets appended after a closing bracket keep the caret parked inside them.
    const pairedBrackets = runHiddenAndroidSequence([
      { rawText: '）', selection: { start: 1, end: 1 }, composing: false, inputType: 'insertText' },
      {
        rawText: '）（）',
        selection: { start: 2, end: 2 },
        composing: false,
        inputType: 'insertText'
      }
    ])
    expect(pairedBrackets.ptyText).toBe('）（）')
    expect(pairedBrackets.repairedValues).toEqual([null, null])
  })

  it('sends each finished Hangul syllable while an Android keyboard still composes the word', () => {
    vi.stubGlobal('navigator', { userAgent: ANDROID_UA })
    const compose = (...states: string[]) =>
      runHiddenAndroidSequence(
        states.map((rawText) => ({
          rawText,
          selection: { start: rawText.length, end: rawText.length },
          composing: true,
          inputType: 'insertCompositionText'
        }))
      )

    // Captured from Gboard's Cheonjiin 10-key, which shows its dots as ㆍ and ： while a vowel forms.
    const word = compose(
      'ㅎ',
      '히',
      '하',
      '핫',
      '핫ㆍ',
      '하서',
      '하세',
      '하셍',
      '하셍ㆍ',
      '하셍：',
      '하세요'
    )
    expect([word.payloads, word.held]).toEqual([['하', '세'], '요'])

    // A final consonant can still join the syllable before it, so nothing is sent then erased.
    const joined = compose('안', '안ㅅ', '않', '안하')
    expect([joined.payloads, joined.held]).toEqual([['안'], '하'])

    // Japanese converts the whole reading, so it stays held.
    const reading = compose('に', 'にほ', 'にほん')
    expect([reading.payloads, reading.held]).toEqual([[], 'にほん'])
  })

  it('forwards cursor keys to the PTY instead of moving an invisible caret on hidden fields', () => {
    expect(
      getTerminalLiveSpecialKeyDecision({
        key: 'ArrowLeft',
        heldText: '',
        sentText: '调研',
        fieldHidden: true
      })
    ).toEqual({ kind: 'commit-held-then-send', bytes: '\x1b[D' })

    expect(
      getTerminalLiveSpecialKeyDecision({
        key: 'Backspace',
        heldText: '',
        sentText: '调研',
        fieldHidden: true
      })
    ).toEqual({ kind: 'local-edit' })

    // Visible tablet/browser fields still keep ArrowLeft as a local caret move.
    expect(
      getTerminalLiveSpecialKeyDecision({
        key: 'ArrowLeft',
        heldText: '',
        sentText: '调研',
        fieldHidden: false
      })
    ).toEqual({ kind: 'local-edit' })
  })
})
