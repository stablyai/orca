import { describe, expect, it } from 'vitest'
import { normalizeAccountFilterText } from './account-filter'

describe('normalizeAccountFilterText', () => {
  it('folds Turkish capital dotted I for account searches', () => {
    expect(normalizeAccountFilterText('İpek')).toBe('ipek')
    expect(normalizeAccountFilterText('İpek')).toContain(normalizeAccountFilterText('ipek'))
  })
})
