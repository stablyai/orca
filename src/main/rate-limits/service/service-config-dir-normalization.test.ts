import { describe, expect, it } from 'vitest'
import { normalizeClaudeConfigDir } from './service-types'

describe('normalizeClaudeConfigDir', () => {
  it('folds separators only in Windows-spelled paths', () => {
    expect(normalizeClaudeConfigDir('C:\\Users\\u\\.claude')).toBe('C:/Users/u/.claude')
    expect(normalizeClaudeConfigDir('D:/x/')).toBe('D:/x')
    expect(normalizeClaudeConfigDir('\\\\host\\share\\.claude\\')).toBe('//host/share/.claude')
  })

  it('keeps a POSIX backslash as part of the folder name', () => {
    expect(normalizeClaudeConfigDir('/home/u/.claude\\work')).toBe('/home/u/.claude\\work')
    expect(normalizeClaudeConfigDir('/home/u/')).toBe('/home/u')
  })

  it('trims and drops empty values', () => {
    expect(normalizeClaudeConfigDir('  /home/u  ')).toBe('/home/u')
    expect(normalizeClaudeConfigDir('   ')).toBeNull()
    expect(normalizeClaudeConfigDir(null)).toBeNull()
    expect(normalizeClaudeConfigDir(undefined)).toBeNull()
  })
})
