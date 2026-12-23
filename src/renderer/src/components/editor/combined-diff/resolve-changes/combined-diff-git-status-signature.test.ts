import { describe, expect, it } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { buildCombinedGitStatusSnapshot } from './combined-diff-git-status-signature'

describe('buildCombinedGitStatusSnapshot', () => {
  it('changes only the rewritten path signature when its index oid moves', () => {
    const sections = [{ path: 'a.ts' }, { path: 'b.ts' }]
    const entries = (aIndexOid: string): GitStatusEntry[] => [
      { path: 'a.ts', status: 'modified', area: 'staged', indexOid: aIndexOid },
      { path: 'b.ts', status: 'modified', area: 'staged', indexOid: 'cccc' }
    ]
    const before = buildCombinedGitStatusSnapshot(sections, entries('aaaa'))
    const after = buildCombinedGitStatusSnapshot(sections, entries('bbbb'))

    expect(after.pathSignatures.get('a.ts')).not.toBe(before.pathSignatures.get('a.ts'))
    expect(after.pathSignatures.get('b.ts')).toBe(before.pathSignatures.get('b.ts'))
  })
})
