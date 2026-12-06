import { describe, expect, it } from 'vitest'
import {
  deriveFallbackToolInputPreview,
  deriveToolInputPreview,
  readString
} from './tool-input-preview'

describe('deriveToolInputPreview', () => {
  it('returns undefined without throwing for Object.prototype tool names', () => {
    for (const toolName of [
      'constructor',
      'toString',
      'valueOf',
      'hasOwnProperty',
      '__proto__'
    ]) {
      expect(() => deriveToolInputPreview(toolName, { command: 'ls' })).not.toThrow()
      expect(deriveToolInputPreview(toolName, { command: 'ls' })).toBeUndefined()
    }
  })

  it('extracts the first non-blank own string field for known tools', () => {
    expect(deriveToolInputPreview('Bash', { command: 'git status' })).toBe('git status')
    expect(deriveToolInputPreview('Read', { file_path: '   ', path: 'src/index.ts' })).toBe(
      'src/index.ts'
    )
    expect(deriveToolInputPreview('Bash', 'raw command')).toBe('raw command')
    expect(deriveToolInputPreview('Bash', ['git status'])).toBeUndefined()
  })

  it('ignores inherited prototype properties on toolInput objects', () => {
    const inherited = Object.create({ command: 'inherited-cmd' })
    expect(deriveToolInputPreview('Bash', inherited)).toBeUndefined()
    expect(deriveFallbackToolInputPreview(inherited)).toBeUndefined()
    expect(readString(inherited, 'command')).toBeUndefined()
  })
})

describe('deriveFallbackToolInputPreview', () => {
  it('extracts fallback own string fields and ignores arrays or non-objects', () => {
    expect(deriveFallbackToolInputPreview({ query: 'auth flow' })).toBe('auth flow')
    expect(deriveFallbackToolInputPreview('plain input')).toBe('plain input')
    expect(deriveFallbackToolInputPreview(['not', 'a', 'record'])).toBeUndefined()
    expect(deriveFallbackToolInputPreview(null)).toBeUndefined()
  })
})
