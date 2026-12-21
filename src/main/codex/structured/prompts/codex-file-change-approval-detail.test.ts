import { describe, expect, it } from 'vitest'
import { approvalDetailChip } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-detail-chip'
import { codexFileChangeApprovalDetail } from './codex-file-change-approval-detail'

describe('a Codex file-change approval chip', () => {
  it('shows the changed file, not the diff', () => {
    const detail = codexFileChangeApprovalDetail([
      { path: 'src/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' }
    ])
    expect(detail && approvalDetailChip(detail)).toBe('update src/a.ts')
  })

  it('shows the first file of several', () => {
    const detail = codexFileChangeApprovalDetail([
      { path: 'src/a.ts', kind: { type: 'add' }, diff: '+new' },
      { path: 'src/b.ts', kind: { type: 'delete' }, diff: '-old' }
    ])
    expect(detail && approvalDetailChip(detail)).toBe('add src/a.ts')
  })
})
