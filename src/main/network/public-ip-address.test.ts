import { describe, expect, it } from 'vitest'
import { isPublicIpAddress } from './public-ip-address'

describe('isPublicIpAddress', () => {
  it.each([
    '64:ff9b::127.0.0.1',
    '64:ff9b::a9fe:a9fe',
    '::127.0.0.1',
    '::1',
    '0:0:0:0:0:ffff:7f00:1',
    '::ffff:0:10.0.0.1',
    'fec0::1',
    '2002:7f00:1::',
    // Teredo whose client, with its bits flipped, is 127.0.0.1.
    '2001:0:4136:e378:8000:63bf:80ff:fffe',
    'fe80::1%en0',
    '2001:2::d',
    'not-an-address'
  ])('%s is not public', (address) => {
    expect(isPublicIpAddress(address)).toBe(false)
  })

  it.each([
    '93.184.216.34',
    '2606:4700:4700::1111',
    '::ffff:93.184.216.34',
    '64:ff9b::93.184.216.34',
    '2002:5db8:d822::',
    '2001:0:4136:e378:8000:63bf:a247:27dd'
  ])('%s is public', (address) => {
    expect(isPublicIpAddress(address)).toBe(true)
  })
})
