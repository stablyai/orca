import { describe, expect, it } from 'vitest'
import { pathTail } from '../../resources/plugins/launch/quibo.quibo-factory/src/path-tail'

describe('pathTail', () => {
  it('keeps the end of a long path with either separator', () => {
    expect(pathTail('/home/someone/clients/learning-heroes/hub', 24)).toBe('…/learning-heroes/hub')
    expect(pathTail('C:\\Users\\someone\\clients\\learning-heroes\\hub', 24)).toBe(
      '…\\learning-heroes\\hub'
    )
    expect(pathTail('/a/averyveryverylongfoldername', 10)).toBe('…oldername')
    expect(pathTail('/short/hub', 24)).toBe('/short/hub')
  })
})
