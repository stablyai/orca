import { describe, expect, it } from 'vitest'
import { copySelectionOutcome } from './mobile-browser-copy-selection'

const reply = (text: string, tooLarge = false) => ({ text, tooLarge, forwardKeypress: false })

describe('copySelectionOutcome', () => {
  it('copies the selected text', () => {
    expect(copySelectionOutcome(reply('hello'))).toEqual({ kind: 'copy', text: 'hello' })
  })

  it('never copies when the host says the selection was too large', () => {
    expect(copySelectionOutcome(reply('', true))).toEqual({ kind: 'tooLarge' })
  })

  it('reports an empty selection, including one in a frame the host could not reach', () => {
    expect(copySelectionOutcome(reply(''))).toEqual({ kind: 'empty' })
    expect(copySelectionOutcome({ text: '', tooLarge: false, forwardKeypress: true })).toEqual({
      kind: 'empty'
    })
  })
})
