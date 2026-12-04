import { describe, expect, it } from 'vitest'
import { ignoresRemoteSelection } from './remote-selection-scope'

describe('ignoresRemoteSelection', () => {
  it('keeps plain `orca open --environment` routed to the remote runtime while scoping `--new-window` locally', () => {
    expect(ignoresRemoteSelection(['open'])).toBe(false)
    expect(ignoresRemoteSelection(['open'], new Map([['environment', 'build-box']]))).toBe(false)
    expect(ignoresRemoteSelection(['open'], new Map([['new-window', true]]))).toBe(true)
    expect(
      ignoresRemoteSelection(
        ['open'],
        new Map<string, string | boolean>([
          ['new-window', true],
          ['environment', 'build-box']
        ])
      )
    ).toBe(true)
  })
})
