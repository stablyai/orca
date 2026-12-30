import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { localCreatePath } from './local-create-context'

describe('localCreatePath', () => {
  const pathSettings = {
    workspaceDir: '/home/user',
    nestWorkspaces: false,
    worktreeFolderNamePattern: '{salt}-{name}'
  }
  const repo = { path: '/home/user/my-repo' }

  it('fills {salt} from a typed name retry', () => {
    const create = {
      args: { nameWasGenerated: false },
      sanitizedName: 'feature',
      repo,
      pathSettings
    }
    expect(localCreatePath(create, '/home/user', 'feature')).toBe(resolve('/home/user/feature'))
    expect(localCreatePath(create, '/home/user', 'feature-2')).toBe(resolve('/home/user/2-feature'))
  })

  it('treats a generated name retry as a new name with no salt', () => {
    const create = {
      args: { nameWasGenerated: true },
      sanitizedName: 'anchovy',
      repo,
      pathSettings
    }
    expect(localCreatePath(create, '/home/user', 'anchovy-2')).toBe(resolve('/home/user/anchovy-2'))
  })
})
