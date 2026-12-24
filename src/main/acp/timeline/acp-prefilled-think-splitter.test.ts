import { describe, expect, it } from 'vitest'
import {
  AcpPrefilledThinkStream,
  type AcpThinkFallbackSegment
} from './acp-prefilled-think-splitter'

function run(chunks: readonly string[], flush = true): AcpThinkFallbackSegment[] {
  const stream = new AcpPrefilledThinkStream()
  const segments = chunks.flatMap((chunk) => stream.push(chunk))
  return flush ? [...segments, ...stream.flush()] : segments
}

describe('AcpPrefilledThinkStream', () => {
  it('splits a prefilled closing think tag into reasoning and trimmed assistant body', () => {
    const segments = run([
      'ows. The user wants a summary.',
      ' </think>\n\n  - やったこと: まとめた'
    ])
    expect(segments).toEqual([
      { channel: 'reasoning', text: 'ows. The user wants a summary. </think>' },
      { channel: 'assistant', text: '- やったこと: まとめた' }
    ])
  })

  it('keeps streaming chunks buffered until the closing tag arrives', () => {
    const stream = new AcpPrefilledThinkStream()
    expect(stream.push('ows. Thinking')).toEqual([])
    expect(stream.push(' through the closing tag</thi')).toEqual([])
    expect(stream.push('nk>\n  - やったこと: done')).toEqual([
      { channel: 'reasoning', text: 'ows. Thinking through the closing tag</think>' },
      { channel: 'assistant', text: '- やったこと: done' }
    ])
    expect(stream.flush()).toEqual([])
  })

  it('keeps normal <think> pairs unchanged', () => {
    expect(run(['<think>思考</think>本文'])).toEqual([
      { channel: 'assistant', text: '<think>思考</think>本文' }
    ])
    expect(run(['<thi', 'nk>思考</think>本文'])).toEqual([
      { channel: 'assistant', text: '<think>思考</think>本文' }
    ])
  })

  it('releases a tagless response unchanged when flushed at turn end', () => {
    const stream = new AcpPrefilledThinkStream()
    expect(stream.push('通常の')).toEqual([])
    expect(stream.push('本文です')).toEqual([])
    expect(stream.flush()).toEqual([{ channel: 'assistant', text: '通常の本文です' }])
    expect(stream.flush()).toEqual([])
  })

  it('splits at the first closing tag and keeps later closing tags in the body', () => {
    expect(run(['thinking</think>body</think>tail'])).toEqual([
      { channel: 'reasoning', text: 'thinking</think>' },
      { channel: 'assistant', text: 'body</think>tail' }
    ])
  })

  it('ignores literal closing tags inside code fences and inline code', () => {
    expect(run(['Example:\n```\n</think>\n```\nDone.'])).toEqual([
      { channel: 'assistant', text: 'Example:\n```\n</think>\n```\nDone.' }
    ])
    expect(run(['Use `</think>` literally.\n</think>After'])).toEqual([
      { channel: 'reasoning', text: 'Use `</think>` literally.\n</think>' },
      { channel: 'assistant', text: 'After' }
    ])
    expect(run(['Plan:\n```\n</think>\n```\n</think>\n- やったこと: x'])).toEqual([
      { channel: 'reasoning', text: 'Plan:\n```\n</think>\n```\n</think>' },
      { channel: 'assistant', text: '- やったこと: x' }
    ])
    expect(run(['A `</thi', 'nk>` literal.'])).toEqual([
      { channel: 'assistant', text: 'A `</think>` literal.' }
    ])
  })

  it('trims leading whitespace across chunks after the closing tag', () => {
    const stream = new AcpPrefilledThinkStream()
    expect(stream.push('thinking</think>\n  ')).toEqual([
      { channel: 'reasoning', text: 'thinking</think>' }
    ])
    expect(stream.push(' \n')).toEqual([])
    expect(stream.push('- item')).toEqual([{ channel: 'assistant', text: '- item' }])
    expect(stream.push(' more')).toEqual([{ channel: 'assistant', text: ' more' }])
  })
})
