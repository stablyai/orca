import { describe, expect, it } from 'vitest'
import type { ClaudeHostFolders } from './claude-pane-account-folder'
import { resolveClaudePaneFolder } from './claude-pane-account-folder'
import type { ClaudeManagedAccount } from '../managed-account-types'

function saved(id: string, paths: Partial<ClaudeManagedAccount>): ClaudeManagedAccount {
  return {
    id,
    email: `${id}@example.test`,
    managedAuthPath: '',
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0,
    ...paths
  }
}

describe('resolveClaudePaneFolder', () => {
  it('folds case for Windows folders only, never for WSL Linux folders', () => {
    const host: ClaudeHostFolders = { accounts: [], systemDefaultHome: '/home/alice/.claude' }
    const lower = saved('lower', { wslLinuxAuthPath: '/home/alice/config' })
    const upper = saved('upper', { wslLinuxAuthPath: '/home/alice/Config' })
    const linuxTranscript = '/home/alice/Config/projects/p/s.jsonl'
    expect(resolveClaudePaneFolder(linuxTranscript, [lower, upper], host, 'win32')).toEqual({
      kind: 'account',
      accountId: 'upper'
    })
    expect(resolveClaudePaneFolder(linuxTranscript, [lower], host, 'win32')).toEqual({
      kind: 'own-folder'
    })
    const windows = saved('win', { managedAuthPath: 'C:\\Users\\Alice\\.orca\\claude' })
    expect(
      resolveClaudePaneFolder(
        'c:\\users\\alice\\.orca\\claude\\projects\\p\\s.jsonl',
        [windows],
        host,
        'win32'
      )
    ).toEqual({ kind: 'account', accountId: 'win' })
  })

  it('keeps literal backslashes in POSIX config folders', () => {
    const host: ClaudeHostFolders = { accounts: [], systemDefaultHome: '/Users/alice/.claude' }
    const slashed = saved('slashed', { managedAuthPath: '/Users/alice/.claude/work' })
    const backslashed = saved('backslashed', { managedAuthPath: '/Users/alice/.claude\\work' })

    expect(
      resolveClaudePaneFolder(
        '/Users/alice/.claude\\work/projects/repo/s.jsonl',
        [slashed],
        host,
        'darwin'
      )
    ).toEqual({ kind: 'own-folder' })
    expect(
      resolveClaudePaneFolder(
        '/Users/alice/.claude\\work/projects/repo/s.jsonl',
        [slashed, backslashed],
        host,
        'darwin'
      )
    ).toEqual({ kind: 'account', accountId: 'backslashed' })
  })
})
