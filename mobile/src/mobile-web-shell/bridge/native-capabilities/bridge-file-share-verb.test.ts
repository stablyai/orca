import { describe, expect, it } from 'vitest'
import { fileShareParamsSchema } from './bridge-file-share-verb'

const accepts = (params: unknown) => fileShareParamsSchema.safeParse(params).success

describe('native.file.share params', () => {
  it('shares a file outside the workspace only under a grant, and an attachment only from the store', () => {
    expect(
      accepts({ action: 'open', worktreeId: 'wt', absolutePath: '/tmp/out.zip', grantId: 'g' })
    ).toBe(true)
    expect(
      accepts({
        action: 'open',
        attachmentPath:
          '/home/u/.orca/agent-session-attachments/0b9d3c1e-1111-4222-8333-444455556666/a.pdf'
      })
    ).toBe(true)

    expect(accepts({ action: 'open', worktreeId: 'wt', absolutePath: '/etc/passwd' })).toBe(false)
    expect(accepts({ action: 'open', attachmentPath: '/etc/passwd' })).toBe(false)
    expect(
      accepts({ action: 'open', worktreeId: 'wt', relativePath: 'a.txt', absolutePath: '/b' })
    ).toBe(false)
  })
})
