import { describe, expect, it } from 'vitest'
import { BrowserError } from '../../browser-error'
import { agentBrowserSnapshotArgs } from './agent-browser-snapshot-arguments'

describe('agentBrowserSnapshotArgs', () => {
  it('builds snapshot argv for valid flags and CSS selectors', () => {
    expect(
      agentBrowserSnapshotArgs({
        interactive: true,
        compact: true,
        depth: 3,
        selector: '.btn--primary[data-id="--item"]',
        urls: true,
        delta: true,
        full: true
      })
    ).toEqual([
      'snapshot',
      '-i',
      '-c',
      '-d',
      '3',
      '-s',
      '.btn--primary[data-id="--item"]',
      '-u',
      '--delta',
      '--full'
    ])
  })

  it('rejects selectors starting with -- so agent-browser cannot parse them as options', () => {
    expect(() => agentBrowserSnapshotArgs({ selector: '--cdp' })).toThrow(BrowserError)
    expect(() => agentBrowserSnapshotArgs({ selector: '--download' })).toThrow(
      'Snapshot selector cannot start with "--": agent-browser would read it as an option.'
    )
  })
})
