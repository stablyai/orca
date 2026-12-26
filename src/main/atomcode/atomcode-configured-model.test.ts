import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ATOMCODE_DEFAULT_MODEL,
  readAtomcodeConfiguredModel,
  resolveAtomcodeHomeForEnv
} from './atomcode-configured-model'

describe('readAtomcodeConfiguredModel', () => {
  it('returns the default model when env is empty', () => {
    expect(readAtomcodeConfiguredModel({})).toBe(ATOMCODE_DEFAULT_MODEL)
  })

  it('honors ATOMCODE_MODEL when set', () => {
    expect(readAtomcodeConfiguredModel({ ATOMCODE_MODEL: 'AtomGit-Qwen4-35B-A3B' })).toBe(
      'AtomGit-Qwen4-35B-A3B'
    )
  })

  it('falls back to the default when ATOMCODE_MODEL is blank', () => {
    expect(readAtomcodeConfiguredModel({ ATOMCODE_MODEL: '   ' })).toBe(ATOMCODE_DEFAULT_MODEL)
  })
})

describe('resolveAtomcodeHomeForEnv', () => {
  it('uses ATOMCODE_HOME when set', () => {
    expect(resolveAtomcodeHomeForEnv({ ATOMCODE_HOME: '/custom' })).toBe('/custom')
  })

  it('derives from USERPROFILE on Windows-style envs', () => {
    expect(resolveAtomcodeHomeForEnv({ USERPROFILE: 'C:\\Users\\u' })).toBe(
      join('C:\\Users\\u', '.atomcode')
    )
  })
})
