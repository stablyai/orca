import { describe, expect, it } from 'vitest'
import { nonLatinCmdkVimLetter } from './command-vim-keys'

const ctrl = { ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }

describe('nonLatinCmdkVimLetter', () => {
  it('leaves Latin layouts, other letters and other chords to cmdk', () => {
    expect(nonLatinCmdkVimLetter({ ...ctrl, key: 'n', code: 'KeyN' })).toBeNull()
    expect(nonLatinCmdkVimLetter({ ...ctrl, key: 'b', code: 'KeyN' })).toBeNull()
    expect(nonLatinCmdkVimLetter({ ...ctrl, key: 'у', code: 'KeyE' })).toBeNull()
    expect(nonLatinCmdkVimLetter({ ...ctrl, shiftKey: true, key: 'Т', code: 'KeyN' })).toBeNull()
    expect(nonLatinCmdkVimLetter({ ...ctrl, ctrlKey: false, key: 'т', code: 'KeyN' })).toBeNull()
  })
})
