import { describe, expect, it } from 'vitest'
import { classifyMiotsuAddress } from './miotsu-discovery-address'

describe('miotsu discovery address classification', () => {
  it.each([
    ['64:ff9b::a9fe:a9fe', 'metadata'],
    ['64:ff9b::808:808', 'reserved'],
    ['64:ff9b:1::1', 'reserved'],
    ['2002:a9fe:a9fe::1', 'reserved'],
    ['fec0::1', 'reserved'],
    ['168.63.129.16', 'metadata']
  ])('rejects %s as %s', (address, classification) => {
    expect(classifyMiotsuAddress(address)).toBe(classification)
  })

  it('keeps ordinary public addresses public', () => {
    expect(classifyMiotsuAddress('93.184.216.34')).toBe('public')
    expect(classifyMiotsuAddress('2606:4700:4700::1111')).toBe('public')
  })
})
