// The UNC conversion row has no Repair button (worktree repair needs a drive-path repo), so its
// copy for WSL-made worktrees must not tell the user to choose Repair.
import { describe, expect, it } from 'vitest'
import { wslDriveUncConversionMessages } from './wsl-drive-unc-conversion-copy'

describe('UNC conversion refusal copy', () => {
  it('names WSL-made worktrees without pointing at a Repair control', () => {
    const [message] = wslDriveUncConversionMessages(
      {
        outcome: 'refused',
        blockers: [
          {
            kind: 'wsl-authored-worktrees',
            repoId: 'repo',
            paths: ['/mnt/c/src/app-wt', '/mnt/c/src/app-wt2']
          }
        ]
      },
      'C:\\src\\app'
    )
    expect(message).toContain('/mnt/c/src/app-wt, /mnt/c/src/app-wt2')
    expect(message).toContain('keep opening this project through WSL')
    expect(message).not.toMatch(/repair/i)
  })
})
