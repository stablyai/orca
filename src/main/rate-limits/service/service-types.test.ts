import { describe, expect, it } from 'vitest'
import { normalizeClaudeConfigDir } from './service-types'

describe('normalizeClaudeConfigDir', () => {
  it('keeps a literal backslash in a POSIX config folder', () => {
    expect(normalizeClaudeConfigDir('/home/u/.claude\\work/')).toBe('/home/u/.claude\\work')
    expect(normalizeClaudeConfigDir('/home/u/')).toBe('/home/u')
  })

  it('folds separators for a Windows-spelled config folder', () => {
    expect(normalizeClaudeConfigDir('C:\\Users\\U\\.claude\\')).toBe('C:/Users/U/.claude')
    expect(normalizeClaudeConfigDir('D:/x/')).toBe('D:/x')
    expect(normalizeClaudeConfigDir('\\\\host\\share\\.claude\\')).toBe('//host/share/.claude')
  })

  it('trims and drops empty values', () => {
    expect(normalizeClaudeConfigDir('  /home/u  ')).toBe('/home/u')
    expect(normalizeClaudeConfigDir('   ')).toBeNull()
    expect(normalizeClaudeConfigDir(null)).toBeNull()
    expect(normalizeClaudeConfigDir(undefined)).toBeNull()
  })
})
