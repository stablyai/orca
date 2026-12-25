import { describe, expect, it } from 'vitest'

import { mapBridgeError } from './desktop-script-provider-bridge'

describe('mapBridgeError missing python3', () => {
  it('maps Bun spawn ENOENT to unsupported_capability (#82631)', () => {
    const error = mapBridgeError('Executable not found in $PATH: "python3"')
    expect(error.code).toBe('unsupported_capability')
    expect(error.message).toContain('Install python3')
  })

  it('maps Bun spawn ENOENT for the system interpreter path', () => {
    const error = mapBridgeError('Executable not found in $PATH: "/usr/bin/python3"')
    expect(error.code).toBe('unsupported_capability')
  })

  it('maps Node spawn ENOENT to unsupported_capability', () => {
    expect(mapBridgeError('spawn python3 ENOENT').code).toBe('unsupported_capability')
  })

  it('leaves unrelated executables to the fallback', () => {
    expect(mapBridgeError('Executable not found in $PATH: "xdotool"').code).toBe(
      'accessibility_error'
    )
  })
})
