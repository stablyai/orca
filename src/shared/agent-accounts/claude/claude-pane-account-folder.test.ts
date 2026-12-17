import { describe, expect, it } from 'vitest'
import type { ClaudeHostFolders } from './claude-pane-account-folder'
import {
  claudeMoveCrossesOrganization,
  claudeTranscriptPathIn,
  resolveClaudePaneFolder
} from './claude-pane-account-folder'
import type { ClaudeManagedAccount, ClaudeManagedAccountSummary } from '../managed-account-types'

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

describe('claudeMoveCrossesOrganization', () => {
  const summary = (id: string, organizationUuid?: string): ClaudeManagedAccountSummary => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    organizationUuid,
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  })
  const host: ClaudeHostFolders = {
    accounts: [
      summary('work', 'org-work'),
      summary('team', 'org-work'),
      summary('home', 'org-home')
    ],
    systemDefaultOrganizationUuid: 'org-home'
  }

  it('blocks a move between two known organizations', () => {
    expect(
      claudeMoveCrossesOrganization({ kind: 'account', accountId: 'work' }, 'home', host)
    ).toBe(true)
    expect(claudeMoveCrossesOrganization({ kind: 'system-default' }, 'work', host)).toBe(true)
    expect(claudeMoveCrossesOrganization({ kind: 'account', accountId: 'work' }, null, host)).toBe(
      true
    )
  })

  it('allows a move inside one organization', () => {
    expect(
      claudeMoveCrossesOrganization({ kind: 'account', accountId: 'work' }, 'team', host)
    ).toBe(false)
    expect(claudeMoveCrossesOrganization({ kind: 'system-default' }, 'home', host)).toBe(false)
  })

  it('judges an account that runs on System default by System default', () => {
    const legacy: ClaudeManagedAccountSummary = {
      ...summary('legacy'),
      organizationUuid: null,
      runsOnSystemDefault: true
    }
    const withLegacy: ClaudeHostFolders = { ...host, accounts: [...host.accounts, legacy] }
    expect(
      claudeMoveCrossesOrganization({ kind: 'account', accountId: 'work' }, 'legacy', withLegacy)
    ).toBe(true)
    expect(
      claudeMoveCrossesOrganization({ kind: 'account', accountId: 'home' }, 'legacy', withLegacy)
    ).toBe(false)
  })

  it('never blocks on an unknown organization', () => {
    const unknown: ClaudeHostFolders = { accounts: [...host.accounts, summary('new')] }
    expect(
      claudeMoveCrossesOrganization({ kind: 'account', accountId: 'new' }, 'home', unknown)
    ).toBe(false)
    expect(claudeMoveCrossesOrganization({ kind: 'system-default' }, 'work', unknown)).toBe(false)
    expect(claudeMoveCrossesOrganization({ kind: 'own-folder' }, 'home', host)).toBe(false)
    expect(claudeMoveCrossesOrganization(undefined, 'new', unknown)).toBe(false)
  })

  it('blocks a folder no hook has named while another organization is known here', () => {
    expect(claudeMoveCrossesOrganization(undefined, 'home', host)).toBe(true)
    expect(claudeMoveCrossesOrganization(undefined, 'work', host)).toBe(true)
    const oneOrganization: ClaudeHostFolders = {
      accounts: [summary('work', 'org-work'), summary('team', 'org-work')]
    }
    expect(claudeMoveCrossesOrganization(undefined, 'team', oneOrganization)).toBe(false)
  })
})

describe('claudeTranscriptPathIn', () => {
  it('names the same transcript under another config folder', () => {
    expect(
      claudeTranscriptPathIn('/home/me/.orca/claude/a/projects/ws/s.jsonl', '/home/me/.claude/')
    ).toBe('/home/me/.claude/projects/ws/s.jsonl')
    expect(
      claudeTranscriptPathIn('C:\\Users\\Me\\a\\projects\\ws\\s.jsonl', 'C:\\Users\\Me\\b')
    ).toBe('C:\\Users\\Me\\b\\projects\\ws\\s.jsonl')
    expect(
      claudeTranscriptPathIn('C:\\Users\\Me\\a\\projects\\ws\\s.jsonl', 'C:\\Users\\Me\\b\\')
    ).toBe('C:\\Users\\Me\\b\\projects\\ws\\s.jsonl')
    expect(claudeTranscriptPathIn('/managed/a/projects/ws/s.jsonl', '/tmp/claude\\')).toBe(
      '/tmp/claude\\/projects/ws/s.jsonl'
    )
    expect(claudeTranscriptPathIn('/tmp/s.jsonl', '/home/me/.claude')).toBeUndefined()
    expect(claudeTranscriptPathIn(undefined, '/home/me/.claude')).toBeUndefined()
  })
})
