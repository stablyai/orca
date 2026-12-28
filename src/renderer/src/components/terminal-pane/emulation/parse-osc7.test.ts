import { describe, expect, it } from 'vitest'
import { parseOsc7 } from './parse-osc7'

describe('parseOsc7', () => {
  it('rejects mixed-separator and percent-encoded UNC file URIs', () => {
    for (const mixedUnc of [
      'file:///%5Cattacker.example/share',
      'file:///%5cattacker.example%5cshare',
      'file:///\\attacker.example\\share',
      'file://localhost/%5Cattacker.example/share'
    ]) {
      expect(parseOsc7(mixedUnc)).toBeNull()
    }
  })

  it('keeps WSL UNC and normal local file URIs working', () => {
    expect(parseOsc7('file:////wsl.localhost/Ubuntu/home/dev')).toBe(
      '//wsl.localhost/Ubuntu/home/dev'
    )
    expect(parseOsc7('file:///C:/Users/dev')).toBe('C:/Users/dev')
  })
})
