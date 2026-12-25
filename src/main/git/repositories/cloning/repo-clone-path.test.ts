import { statSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  claimCloneTarget,
  cleanupClaimedCloneTarget,
  deriveCloneOwnerFromUrl,
  deriveCloneRepoNameFromUrl
} from './repo-clone-path'

vi.mock('node:fs/promises', () => ({
  lstat: vi.fn(),
  mkdir: vi.fn(),
  rm: vi.fn()
}))

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

describe('deriveCloneOwnerFromUrl', () => {
  it('names the Azure DevOps project, not the _git route marker', () => {
    const remotes = [
      'https://dev.azure.com/contoso/WebShop/_git/storefront',
      'https://contoso@dev.azure.com/contoso/WebShop/_git/storefront',
      'https://contoso.visualstudio.com/WebShop/_git/storefront',
      'https://tfs.example.com/tfs/DefaultCollection/WebShop/_git/storefront',
      'ssh://tfs.example.com:22/tfs/DefaultCollection/WebShop/_git/storefront',
      'git@ssh.dev.azure.com:v3/contoso/WebShop/storefront'
    ]

    expect(remotes.map(deriveCloneOwnerFromUrl)).toEqual(remotes.map(() => 'WebShop'))
    // A real folder named _git in a local or scp path is still the owner.
    expect(
      ['/home/me/_git/repo', 'C:\\work\\_git\\repo', 'git@host:team/_git/repo'].map(
        deriveCloneOwnerFromUrl
      )
    ).toEqual(['_git', '_git', '_git'])
  })
})

it('reports an inaccessible clone target in strict cleanup', async () => {
  const target = join(tmpdir(), 'incoming')
  vi.mocked(lstat)
    .mockResolvedValueOnce(statSync(tmpdir()))
    .mockRejectedValueOnce(fsError('EACCES'))
  const claimed = await claimCloneTarget(target)

  await expect(cleanupClaimedCloneTarget(target, claimed, true)).rejects.toMatchObject({
    code: 'EACCES'
  })
})

describe('Windows clone source path parsing', () => {
  it('strips .git followed by trailing backslashes on drive and UNC clone paths', () => {
    expect(deriveCloneRepoNameFromUrl('C:\\Users\\team\\my-app.git\\')).toBe('my-app')
    expect(deriveCloneRepoNameFromUrl('\\\\server\\share\\team\\my-app.git\\')).toBe('my-app')
    expect(deriveCloneRepoNameFromUrl('C:\\Users\\team\\my-app\\.git\\')).toBe('my-app')
    expect(deriveCloneOwnerFromUrl('C:\\Users\\team\\my-app\\.git\\')).toBe('team')
  })
})
