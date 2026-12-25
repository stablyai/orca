import { describe, expect, it } from 'vitest'
import { wslConfigSelectsMirroredNetworking } from './wsl-mirrored-networking'

describe('wslConfigSelectsMirroredNetworking', () => {
  it('reads networkingMode from [wsl2], else [experimental]', () => {
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\r\nnetworkingMode=mirrored\r\n')).toBe(true)
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\nNetworkingMode = Mirrored')).toBe(true)
    expect(wslConfigSelectsMirroredNetworking('[experimental]\nnetworkingMode=mirrored')).toBe(true)
    // Notepad saves UTF-8 with a byte-order mark before the first section.
    expect(wslConfigSelectsMirroredNetworking('\uFEFF[wsl2]\nnetworkingMode=mirrored')).toBe(true)
    expect(
      wslConfigSelectsMirroredNetworking(
        '[experimental]\nnetworkingMode=mirrored\n[wsl2]\nnetworkingMode=nat'
      )
    ).toBe(false)
  })

  it('treats anything else as NAT', () => {
    expect(wslConfigSelectsMirroredNetworking('')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\nnetworkingMode=nat')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\n# networkingMode=mirrored')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('[boot]\nnetworkingMode=mirrored')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('networkingMode=mirrored')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\nnetworkingMode=mirrored # x')).toBe(false)
  })
})
