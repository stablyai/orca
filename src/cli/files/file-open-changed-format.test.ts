import { describe, expect, it } from 'vitest'
import { formatOpenChangedResult } from './file-open-changed-format'

describe('formatOpenChangedResult', () => {
  it('uses the singular for one opened and one skipped target', () => {
    expect(
      formatOpenChangedResult({
        worktree: 'wt',
        mode: 'diff',
        opened: [{ path: 'a.ts', mode: 'diff', opened: true }],
        skipped: [{ path: 'b.png', mode: 'diff', opened: false, reason: 'binary file' }],
        totalChanged: 2
      })
    ).toBe('Opened 1 changed file target.\nSkipped 1 changed file target:\n- b.png: binary file')
  })
})
