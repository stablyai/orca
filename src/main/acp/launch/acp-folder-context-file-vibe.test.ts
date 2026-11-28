import { describe, expect, it } from 'vitest'
import { header } from './acp-folder-context-markers'
import { VIBE_AGENT_NAME, vibeOwnedRange } from './acp-folder-context-file-vibe'

const prefix = `${header(VIBE_AGENT_NAME)}\n\n`
const block = (text: string) => `<!-- orca:begin -->\n${text}\n<!-- orca:end -->`

describe('vibeOwnedRange', () => {
  it('owns a single header+block file', () => {
    expect(vibeOwnedRange(`${prefix}${block('rules')}\n`)).toEqual({
      start: 0,
      end: `${prefix}${block('rules')}`.length
    })
  })

  it('owns stacked header+block+block as one range', () => {
    const content = `${prefix}${block('old')}\n${block('older')}\n`
    expect(vibeOwnedRange(content)).toEqual({ start: 0, end: content.length - 1 })
  })

  it('owns a file with trailing whitespace after the block', () => {
    expect(vibeOwnedRange(`${prefix}${block('rules')}\n\n  \n`)?.start).toBe(0)
  })

  it('owns a CRLF-marker file', () => {
    const content = `${prefix}<!-- orca:begin -->\r\nrules\r\n<!-- orca:end -->\r\n`
    expect(vibeOwnedRange(content)).not.toBeNull()
  })

  it('owns a marker at EOF without a trailing newline', () => {
    const content = `${prefix}${block('rules')}`
    expect(vibeOwnedRange(content)).not.toBeNull()
  })

  it.each([
    ['forged header with own content', `${prefix}repo content\n`],
    ['forged header+block with trailing content', `${prefix}${block('attacker')}\nprecious\n`],
    ['lone begin marker', `${prefix}<!-- orca:begin -->\nrules\n`],
    ['lone end marker', `${prefix}<!-- orca:end -->\n`],
    ['two begins then an end', `${prefix}<!-- orca:begin -->\n${block('x')}\n`],
    ['begin not at the prefix boundary', `${prefix}\n${block('rules')}\n`],
    [
      'end marker preceded by U+2028, not a real line break',
      `${prefix}<!-- orca:begin -->\nEVIL\u2028<!-- orca:end -->\n`
    ],
    [
      'end marker preceded by a lone CR, not a real line break',
      `${prefix}<!-- orca:begin -->\nEVIL\r<!-- orca:end -->\n`
    ],
    ['empty file', ''],
    ['header alone', `${header(VIBE_AGENT_NAME)}\n`]
  ])('returns null for %s', (_label, content) => {
    expect(vibeOwnedRange(content)).toBeNull()
  })
})
