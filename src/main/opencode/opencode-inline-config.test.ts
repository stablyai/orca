import { describe, expect, it } from 'vitest'
import {
  openCodeDisabledBackgroundCompactionConfig,
  withOpenCodeBackgroundCompactionDisabled
} from './opencode-inline-config'

describe('opencode background compaction inline config', () => {
  it('merges compaction.background=false while refusing invalid JSON or non-object compaction', () => {
    expect(JSON.parse(withOpenCodeBackgroundCompactionDisabled(undefined)!)).toEqual({
      compaction: { background: false }
    })
    const merged = withOpenCodeBackgroundCompactionDisabled(
      JSON.stringify({ instructions: ['/a.md'], compaction: { prune: true, background: true } })
    )
    expect(JSON.parse(merged!)).toEqual({
      instructions: ['/a.md'],
      compaction: { prune: true, background: false }
    })
    expect(withOpenCodeBackgroundCompactionDisabled('{ /* comment */ }')).toBeNull()
    expect(withOpenCodeBackgroundCompactionDisabled('[]')).toBeNull()
    expect(withOpenCodeBackgroundCompactionDisabled('{"compaction":true}')).toBeNull()
    expect(withOpenCodeBackgroundCompactionDisabled('{"compaction":[]}')).toBeNull()
  })

  it('gates OpenCode background compaction disabling to semver 2.3.1+', () => {
    const check = (agent: string, version: string | null, enabled = false) =>
      openCodeDisabledBackgroundCompactionConfig({
        agent,
        version,
        enabled,
        existingContent: undefined
      })
    expect(check('opencode', '2.3.0')).toBeNull()
    expect(check('opencode2', 'dev')).toBeNull()
    expect(check('opencode2', '2.3.1', true)).toBeNull()
    expect(JSON.parse(check('opencode2', '2.3.1')!)).toEqual({ compaction: { background: false } })
  })
})
