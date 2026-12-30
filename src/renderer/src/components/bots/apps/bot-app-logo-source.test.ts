import { describe, expect, it } from 'vitest'
import { botAppLogoSource } from './bot-app-logo-source'

describe('botAppLogoSource', () => {
  it('finds Suno.cn’s brand by its hyphenated id or display name', () => {
    expect(botAppLogoSource('suno-cn', 'https://agent.suno.cn/mcp/v1')).toEqual({
      kind: 'brand',
      id: 'sunocn'
    })
    expect(botAppLogoSource('Suno.cn 苏诺之音')).toEqual({ kind: 'brand', id: 'sunocn' })
  })
})
