import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { buildKnownOrcaWorkspaceLayouts } from '../../../../shared/worktree/visibility/ownership'
import {
  getRetiredNameRegistryForRepo,
  getRemoteRetirementNamespaceKey,
  retireGeneratedWorktreeName
} from '../../../workspaces/removal/retirement/worktree-name-retirement'
import { getRemoteRetirementNamespaceKeysToRead } from '../../../workspaces/removal/retirement/remote-retirement-namespace-reads'
import type { WorktreePathSettings } from './worktree-path-settings'
import {
  getWorktreeNameGitPlatform,
  getWorktreePathSettings,
  sanitizeWorktreeBranchName,
  sanitizeWorktreeName
} from './worktree-logic'
import { sanitizeWorktreeDisplayName } from '../creation/worktree-display-name'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../../git/worktrees/catalog/worktree-path-comparison'

describe('sanitizeWorktreeName', () => {
  it('preserves non-ASCII letters and numbers', () => {
    expect(sanitizeWorktreeName('中文')).toBe('中文')
    expect(sanitizeWorktreeName('日本語 テスト')).toBe('日本語-テスト')
    expect(sanitizeWorktreeName('café-déjà')).toBe('café-déjà')
    expect(sanitizeWorktreeName('Привет мир')).toBe('Привет-мир')
  })

  it('keeps vowel signs and viramas, which are combining marks, with their letters', () => {
    expect(sanitizeWorktreeName('हिन्दी परीक्षण')).toBe('हिन्दी-परीक्षण')
    expect(sanitizeWorktreeName('ที่นี่ ทดสอบ')).toBe('ที่นี่-ทดสอบ')
  })

  it('composes decomposed accents and split vowels instead of turning them into dashes', () => {
    expect(sanitizeWorktreeName('Rene\u0301e')).toBe('Ren\u00e9e')
    expect(sanitizeWorktreeName('Tie\u0302\u0301ng Vie\u0323\u0302t')).toBe('Ti\u1ebfng-Vi\u1ec7t')
    expect(sanitizeWorktreeName('\u0995\u09c7\u09be\u09a8')).toBe('\u0995\u09cb\u09a8')
  })

  it('turns an overlong mark run into a dash instead of composing it', () => {
    expect(sanitizeWorktreeName(`a${'\u0301'.repeat(100)}b`)).toBe('a-b')
  })

  it('prefixes Windows device names, which Git for Windows cannot create a folder or ref for', () => {
    expect(sanitizeWorktreeName('con', 'win32')).toBe('_con')
    expect(sanitizeWorktreeName('AUX', 'win32')).toBe('_AUX')
    expect(sanitizeWorktreeName('nul.txt', 'win32')).toBe('_nul.txt')
    expect(sanitizeWorktreeName('com0', 'win32')).toBe('com0')
    expect(sanitizeWorktreeName('console', 'win32')).toBe('console')
    expect(sanitizeWorktreeName('COM10', 'win32')).toBe('COM10')
    expect(sanitizeWorktreeBranchName('con', 'win32')).toBe('_con')
    expect(sanitizeWorktreeBranchName('aux/nul.txt', 'win32')).toBe('_aux/_nul.txt')
    expect(sanitizeWorktreeBranchName('fix/console', 'win32')).toBe('fix/console')
  })

  it('keeps Windows device names off Windows', () => {
    expect(sanitizeWorktreeName('con', 'linux')).toBe('con')
    expect(sanitizeWorktreeBranchName('aux/nul.txt', 'linux')).toBe('aux/nul.txt')
  })

  it('keeps Windows device names for WSL-backed repos on Windows', () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      expect(getWorktreeNameGitPlatform('C:\\repo', {})).toBe('win32')
      expect(getWorktreeNameGitPlatform('C:\\repo', { wslDistro: 'Ubuntu' })).toBe('linux')
      expect(getWorktreeNameGitPlatform('\\\\wsl$\\Ubuntu\\home\\me\\repo', {})).toBe('linux')
      expect(getWorktreeNameGitPlatform('//wsl.localhost/Ubuntu/home/me/repo', {})).toBe('linux')
    } finally {
      platform.mockRestore()
    }
  })

  it('turns invisible marks into dashes as other separators', () => {
    expect(sanitizeWorktreeName('Fix\ufe0f login')).toBe('Fix-login')
    expect(sanitizeWorktreeName('a\u034fb')).toBe('a-b')
  })
})

describe('sanitizeWorktreeBranchName', () => {
  it('rewrites reserved .lock ref components, folding a preceding dash', () => {
    expect(sanitizeWorktreeBranchName('fix-.lock/item.lock.lock')).toBe('fix-lock/item.lock-lock')
  })
})

describe('sanitizeWorktreeDisplayName', () => {
  it('strips bidi override controls from external artifact titles', () => {
    expect(sanitizeWorktreeDisplayName('Review \u202eexe.txt')).toBe('Review exe.txt')
  })

  it('caps long external titles without splitting a trailing emoji', () => {
    expect(sanitizeWorktreeDisplayName(`${'a'.repeat(119)}😀 tail`)).toBe('a'.repeat(119))
  })
})

describe('areWorktreePathsEqual', () => {
  it('keeps WSL-owned POSIX paths case-sensitive on Windows', () => {
    expect(areWorktreePathsEqual('/home/dev/Repo', '/home/dev/repo', 'win32')).toBe(false)
  })
})
describe('isWorktreePathDescendant', () => {
  it.each([
    ['/repo/wt/main', '/repo/wt', 'linux', true],
    ['/repo/wt', '/repo/wt', 'linux', false],
    ['/repo/wt-main', '/repo/wt', 'linux', false],
    ['/repo/WT/main', '/repo/wt', 'win32', false],
    ['/repo', '/', 'linux', true],
    ['/private/tmp/p/wt/main', '/tmp/p/wt', 'darwin', true],
    ['C:/Users/Dev/Project/wt/main', 'c:\\users\\dev\\project\\wt\\', 'win32', true],
    ['C:/Users/Dev/Project/wt-main', 'C:\\Users\\Dev\\Project\\wt', 'win32', false],
    ['C:/wt/main', 'C:\\', 'win32', true],
    ['D:\\wt\\main', 'C:\\', 'win32', false],
    ['//wsl.localhost/Ubuntu/home', '//wsl.localhost/ubuntu', 'win32', true],
    ['//wsl.localhost/Ubuntu/home/dev/wt/main', '\\\\wsl$\\ubuntu\\home\\dev\\wt', 'win32', true],
    [
      '//wsl.localhost/Ubuntu/home/dev/WT/main',
      '//wsl.localhost/Ubuntu/home/dev/wt',
      'win32',
      false
    ],
    ['/home/dev/wt/main', 'C:\\home\\dev\\wt', 'win32', false]
  ] as const)('%s inside %s on %s: %s', (child, parent, platform, expected) => {
    expect(isWorktreePathDescendant(child, parent, platform)).toBe(expected)
  })
})

describe('host Workspace Directory', () => {
  const hostId = 'ssh:mini' as const
  const repo: Repo = {
    id: 'repo-1',
    path: '/home/me/milvus',
    connectionId: 'mini',
    executionHostId: hostId,
    displayName: 'milvus',
    badgeColor: '#000',
    addedAt: 1,
    kind: 'git'
  }
  const settings = {
    nestWorkspaces: false,
    workspaceDir: '/Users/me/.orca/workspaces',
    hostSettingOverrides: {
      [hostId]: { defaultWorktreeLocation: '/home/me/.orca/workspaces' }
    }
  } satisfies WorktreePathSettings

  it('resolves a remote project to the host directory instead of the client default', () => {
    expect(getWorktreePathSettings(repo, settings).workspaceDir).toBe('/home/me/.orca/workspaces')
  })

  it('keeps a per-project Worktree Location ahead of the host directory', () => {
    expect(
      getWorktreePathSettings({ ...repo, worktreeBasePath: '/srv/custom' }, settings).workspaceDir
    ).toBe('/srv/custom')
  })

  it('names remote retirement probes under the host directory', () => {
    expect(getRemoteRetirementNamespaceKey(repo, settings)).toContain(
      '/home/me/.orca/workspaces/orca-retirement-probe'
    )
  })

  it('reads tombstones from the pre-host sibling probe namespace after upgrade', () => {
    const namespaceKey = getRemoteRetirementNamespaceKey(repo, settings)
    if (!namespaceKey) {
      throw new Error('Expected a remote retirement namespace')
    }

    const keys = getRemoteRetirementNamespaceKeysToRead(repo, namespaceKey, settings)

    expect(keys.some((key) => key.endsWith('/home/me/milvus-orca-retirement-probe'))).toBe(true)
  })

  it('recomputes the retirement namespace when the host Workspace Directory changes', async () => {
    const repoPath = '/home/me/orca-retirement-cache-key'
    const cacheKeyRepo: Repo = { ...repo, path: repoPath }
    const namespaceKeys: string[] = []
    const store = {
      addRetiredWorktreeName: vi.fn(),
      mergeRetiredWorktreeNamesForNamespace: (key: string) => {
        namespaceKeys.push(key)
        return true
      }
    }
    const settingsAtA = {
      ...settings,
      hostSettingOverrides: { [hostId]: { defaultWorktreeLocation: '/home/me/workspaces-a' } }
    }
    const settingsAtB = {
      ...settings,
      hostSettingOverrides: { [hostId]: { defaultWorktreeLocation: '/home/me/workspaces-b' } }
    }

    await retireGeneratedWorktreeName(store, cacheKeyRepo, settingsAtA, 'nautilus')
    await retireGeneratedWorktreeName(store, cacheKeyRepo, settingsAtB, 'nautilus-2')

    expect(namespaceKeys[0]).toContain('/home/me/workspaces-a/orca-retirement-probe')
    expect(namespaceKeys[1]).toContain('/home/me/workspaces-b/orca-retirement-probe')
    expect(namespaceKeys[1]).not.toBe(namespaceKeys[0])
  })

  it('switches retirement namespaces when a host directory is added or removed at the same path', async () => {
    const cacheKeyRepo: Repo = { ...repo, path: '/home/me/orca-retirement-config-toggle' }
    const namespaceKeys: string[] = []
    const registries = new Map<string, { exhaustedTiers: number; names: string[] }>()
    const store = {
      addRetiredWorktreeName: vi.fn(),
      getRetiredWorktreeNameRegistry: () => ({ exhaustedTiers: 0, names: [] }),
      getRetiredWorktreeNameRegistryForNamespace: (key: string) =>
        registries.get(key) ?? { exhaustedTiers: 0, names: [] },
      mergeRetiredWorktreeNames: () => true,
      mergeRetiredWorktreeNamesForNamespace: (key: string, names: Iterable<string>) => {
        namespaceKeys.push(key)
        const current = registries.get(key) ?? { exhaustedTiers: 0, names: [] }
        registries.set(key, { ...current, names: [...current.names, ...names] })
        return true
      }
    }
    const withHostDirectory = {
      ...settings,
      workspaceDir: '/home/me/.orca/workspaces',
      hostSettingOverrides: {
        [hostId]: { defaultWorktreeLocation: '/home/me/.orca/workspaces' }
      }
    }
    const withoutHostDirectory = { ...withHostDirectory, hostSettingOverrides: {} }

    expect(getWorktreePathSettings(cacheKeyRepo, withHostDirectory).workspaceDir).toBe(
      getWorktreePathSettings(cacheKeyRepo, withoutHostDirectory).workspaceDir
    )

    await retireGeneratedWorktreeName(store, cacheKeyRepo, withHostDirectory, 'retired-host-name')
    await retireGeneratedWorktreeName(
      store,
      cacheKeyRepo,
      withoutHostDirectory,
      'retired-sibling-name'
    )

    const hostNamespaceKey = namespaceKeys[0]
    const siblingNamespaceKey = namespaceKeys[1]
    expect(hostNamespaceKey).toContain('/home/me/.orca/workspaces/orca-retirement-probe')
    expect(siblingNamespaceKey).toContain(
      '/home/me/orca-retirement-config-toggle-orca-retirement-probe'
    )
    expect(siblingNamespaceKey).not.toBe(hostNamespaceKey)

    const siblingRegistry = await getRetiredNameRegistryForRepo(
      store,
      cacheKeyRepo,
      [],
      withoutHostDirectory
    )
    const hostRegistry = await getRetiredNameRegistryForRepo(
      store,
      cacheKeyRepo,
      [],
      withHostDirectory
    )
    expect(siblingRegistry.names).toContain('retired-sibling-name')
    expect(hostRegistry.names).toContain('retired-host-name')
  })

  it('recognizes the host directory as a known Orca workspace layout', () => {
    const layouts = buildKnownOrcaWorkspaceLayouts(
      {
        nestWorkspaces: false,
        workspaceDir: settings.workspaceDir,
        workspaceDirHistory: [],
        hostSettingOverrides: settings.hostSettingOverrides
      },
      repo
    )

    expect(layouts.map((layout) => layout.path)).toContain('/home/me/.orca/workspaces')
  })
})
