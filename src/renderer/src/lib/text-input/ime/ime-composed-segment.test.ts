import { describe, expect, it } from 'vitest'
import {
  applyDeferredCompositionClear,
  beginImeComposition,
  imeComposedSegment,
  recordDeferredCompositionClear,
  resolveDeferredCompositionClear,
  settleDeferredCompositionClear
} from './ime-composed-segment'

describe('imeComposedSegment', () => {
  it('uses the captured selection so mid-draft composition does not rotate repeated characters', () => {
    // Caret moved one character left in "/plan 明天", composing "天气" between 明 and 天.
    expect(imeComposedSegment('/plan 明天', '/plan 明天气天', { start: 7, end: 7 })).toBe('天气')
  })

  it('keeps the composed segment when adjacent emoji share a UTF-16 high surrogate', () => {
    expect(imeComposedSegment('😀', '😁😀')).toBe('😁')
    expect(imeComposedSegment('/plan 😀', '/plan 😁😀')).toBe('😁')
    expect(imeComposedSegment('/plan 😀', '/plan 😁😀', { start: 6, end: 6 })).toBe('😁')
    expect(imeComposedSegment('😀', '😁')).toBe('😁')
  })

  it('keeps the composed segment when two surrogate pairs share a UTF-16 low surrogate', () => {
    expect(imeComposedSegment('\uD83C\uDC00', '\uD83E\uDC00')).toBe('\uD83E\uDC00')
  })

  it('falls back to a diff when the IME reconverts outside the captured selection', () => {
    expect(imeComposedSegment('にほんご', '日本語', { start: 4, end: 4 })).toBe('日本語')
  })

  it('keeps ordinary end-of-field composition unchanged', () => {
    expect(imeComposedSegment('/plan 明天', '/plan 明天见面', { start: 8, end: 8 })).toBe('见面')
  })
})

describe('resolveDeferredCompositionClear', () => {
  it('preserves committed text before an active composition when a delayed send clears', () => {
    expect(
      resolveDeferredCompositionClear(
        { kind: 'submitted', submitted: '/plan 明天' },
        '/plan 明天下午',
        '/plan 明天下午见面',
        { start: 10, end: 10 }
      )
    ).toEqual({ value: '下午见面', caret: 4 })
  })

  it('preserves plain typed prefix before an active composition when a delayed send clears', () => {
    expect(
      resolveDeferredCompositionClear(
        { kind: 'submitted', submitted: '/plan 明天' },
        '/plan 明天123',
        '/plan 明天123见面',
        { start: 11, end: 11 }
      )
    ).toEqual({ value: '123见面', caret: 5 })
  })

  it('places composed text and caret accurately when composing inside or before kept text', () => {
    expect(
      resolveDeferredCompositionClear(
        { kind: 'submitted', submitted: '/plan 明天' },
        '/plan 明天下午',
        '/plan 明天见面下午',
        { start: 8, end: 8 }
      )
    ).toEqual({ value: '见面下午', caret: 2 })

    expect(
      resolveDeferredCompositionClear(
        { kind: 'submitted', submitted: '/plan 明天' },
        '/plan 明天下午',
        '/plan 明天下见面午',
        { start: 9, end: 9 }
      )
    ).toEqual({ value: '下见面午', caret: 3 })
  })

  it('preserves kept prefix when the active composition is cancelled', () => {
    expect(
      resolveDeferredCompositionClear(
        { kind: 'submitted', submitted: '/plan 明天' },
        '/plan 明天下午',
        '/plan 明天下午',
        { start: 10, end: 10 }
      )
    ).toEqual({ value: '下午', caret: 2 })
  })

  it('keeps only the composed text when the caret moved left inside the submitted prompt', () => {
    expect(
      resolveDeferredCompositionClear(
        { kind: 'submitted', submitted: '/plan 明天' },
        '/plan 明天',
        '/plan 明天气天',
        { start: 7, end: 7 }
      )
    ).toEqual({ value: '天气', caret: 2 })
  })

  it('returns null when the user already replaced the submitted prompt before composing', () => {
    expect(
      resolveDeferredCompositionClear(
        { kind: 'submitted', submitted: '/plan 明天' },
        '改一下内容',
        '改一下内容见面',
        { start: 5, end: 5 }
      )
    ).toBeNull()
  })

  it('falls back to clearing the whole base when a non-submission clear was dropped', () => {
    expect(
      resolveDeferredCompositionClear({ kind: 'all' }, '/plan 明天', '/plan 明天气天', {
        start: 7,
        end: 7
      })
    ).toEqual({ value: '天气', caret: 2 })
  })
})

describe('settleDeferredCompositionClear and applyDeferredCompositionClear', () => {
  it('consumes the recorded submission clear once and updates element value and caret', () => {
    const scope = 'scope:ime-deferred'
    const state = beginImeComposition(scope, {
      value: '/plan 明天下午',
      selectionStart: 10,
      selectionEnd: 10
    })
    recordDeferredCompositionClear(scope, '/plan 明天')
    state.droppedAll = true

    const writes: string[] = []
    let value = '/plan 明天下午见面'
    let selection: [number, number] = [12, 12]
    const element = {
      get value() {
        return value
      },
      set value(next: string) {
        writes.push(next)
        value = next
      },
      setSelectionRange(from: number, to: number) {
        selection = [from, to]
      }
    }

    expect(applyDeferredCompositionClear(scope, state, element)).toBe(true)
    expect(writes).toEqual(['', '下午见面'])
    expect(value).toBe('下午见面')
    expect(selection).toEqual([4, 4])

    // Must not leak into a subsequent composition.
    expect(settleDeferredCompositionClear(scope, state, '/plan 明天下午见面')).toBeNull()
  })
})
