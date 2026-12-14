// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  HOME_BROWSE_WORKTREE_ID,
  collectExplorerBotChatBrowseChoices,
  collectExplorerBotChatCandidateRows,
  collectExplorerBrowseChoices,
  explorerBrowseWorktreeLabel,
  explorerBrowseWorktreePath,
  explorerBrowseWorktreeSameHost,
  explorerBrowseWorktreeSubtitleHint,
  resolveExplorerBrowseWorktree,
  type WorktreeRowLike
} from './file-explorer-browse-worktree'

function row(id: string, overrides: Partial<WorktreeRowLike> = {}): WorktreeRowLike {
  return {
    id,
    repoId: 'repo-1',
    path: `/repos/\${id}`,
    displayName: id,
    ...overrides
  }
}

describe('explorerBrowseWorktreeLabel', () => {
  it('prefers the display name, then the branch with refs stripped, then the folder', () => {
    expect(
      explorerBrowseWorktreeLabel({ displayName: ' Fix login ', branch: 'feat/x', path: '/r/wt' })
    ).toBe('Fix login')
    expect(
      explorerBrowseWorktreeLabel({ displayName: '', branch: 'refs/heads/feat/y', path: '/r/wt' })
    ).toBe('feat/y')
    expect(
      explorerBrowseWorktreeLabel({ displayName: '', branch: '', path: '/repos/my-checkout' })
    ).toBe('my-checkout')
    expect(explorerBrowseWorktreeLabel({ displayName: null, branch: null, path: null })).toBe('')
  })
})

describe('explorerBrowseWorktreeSameHost', () => {
  it('treats a missing hostId as the local host', () => {
    expect(explorerBrowseWorktreeSameHost({}, {})).toBe(true)
    expect(explorerBrowseWorktreeSameHost({ hostId: 'ssh:box' }, {})).toBe(false)
    expect(explorerBrowseWorktreeSameHost({ hostId: 'ssh:box' }, { hostId: 'ssh:box' })).toBe(true)
  })
})

describe('collectExplorerBrowseChoices', () => {
  it('returns no choices without an active worktree', () => {
    expect(
      collectExplorerBrowseChoices({ activeWorktree: null, repoWorktrees: [row('a')] })
    ).toEqual([])
  })

  it('lists the bot home first, excludes it from the rows, and puts same-host rows first', () => {
    const active = row('wt-active', { displayName: '', branch: 'main', hostId: 'ssh:box' })
    const sameHost = row('wt-same', { displayName: 'Same', path: '/repos/same', hostId: 'ssh:box' })
    const otherHost = row('wt-other', { displayName: 'Other', path: '/repos/other' })
    const choices = collectExplorerBrowseChoices({
      activeWorktree: active,
      repoWorktrees: [otherHost, sameHost, active]
    })
    expect(choices.map((choice) => choice.id)).toEqual([
      HOME_BROWSE_WORKTREE_ID,
      'wt-same',
      'wt-other'
    ])
    expect(choices[0]).toMatchObject({ home: true, sameHost: true, label: 'main' })
    expect(choices[1]).toMatchObject({ sameHost: true, label: 'Same', subtitle: '/repos/same' })
    expect(choices[2]).toMatchObject({ sameHost: false, label: 'Other' })
  })

  it('falls back to the path folder for the home label', () => {
    const active = row('wt-active', { displayName: '', branch: null, path: '/repos/bot-checkout' })
    const choices = collectExplorerBrowseChoices({ activeWorktree: active, repoWorktrees: [] })
    expect(choices[0]?.label).toBe('bot-checkout')
  })

  it('lets the host predicate decide reachability, defaulting to hostId comparison', () => {
    const active = row('wt-active', { hostId: 'runtime:vm' })
    const local = row('wt-local', { displayName: 'Local' })
    const remote = row('wt-remote', { displayName: 'Remote' })
    const choices = collectExplorerBrowseChoices({
      activeWorktree: active,
      repoWorktrees: [remote, local],
      isSameOwner: (candidate) => candidate.id === 'wt-local'
    })
    expect(choices.map((choice) => choice.sameHost)).toEqual([true, true, false])
    const defaulted = collectExplorerBrowseChoices({
      activeWorktree: row('wt-active'),
      repoWorktrees: [row('wt-other')]
    })
    expect(defaulted.map((choice) => choice.sameHost)).toEqual([true, true])
  })
})

describe('resolveExplorerBrowseWorktree', () => {
  const rows = [row('wt-a'), row('wt-b')]

  it('resolves null for home, empty, the active id, and unknown ids', () => {
    expect(resolveExplorerBrowseWorktree(null, 'wt-active', rows)).toBeNull()
    expect(resolveExplorerBrowseWorktree(HOME_BROWSE_WORKTREE_ID, 'wt-active', rows)).toBeNull()
    expect(resolveExplorerBrowseWorktree('wt-active', 'wt-active', rows)).toBeNull()
    expect(resolveExplorerBrowseWorktree('wt-missing', 'wt-active', rows)).toBeNull()
    expect(resolveExplorerBrowseWorktree(undefined, 'wt-active', undefined)).toBeNull()
  })

  it('resolves the picked row', () => {
    expect(resolveExplorerBrowseWorktree('wt-a', 'wt-active', rows)?.id).toBe('wt-a')
  })
})

describe('explorerBrowseWorktreePath', () => {
  it('prefers the task folder root and tolerates null', () => {
    expect(explorerBrowseWorktreePath({ taskFolderRoot: '/t', path: '/p' })).toBe('/t')
    expect(explorerBrowseWorktreePath({ path: '/p' })).toBe('/p')
    expect(explorerBrowseWorktreePath({ taskFolderRoot: undefined, path: undefined })).toBeNull()
    expect(explorerBrowseWorktreePath(null)).toBeNull()
  })
})

describe('explorerBrowseWorktreeSubtitleHint', () => {
  it('keeps the tail segments so the project folder stays visible', () => {
    expect(
      explorerBrowseWorktreeSubtitleHint('/home/yewenbin/work/data-platform/datav-engine')
    ).toBe('…/data-platform/datav-engine')
    expect(explorerBrowseWorktreeSubtitleHint('/repos/demo-repo')).toBe('/repos/demo-repo')
    expect(explorerBrowseWorktreeSubtitleHint('/repos/a/b/c')).toBe('…/b/c')
  })

  it('splits Windows separators before selecting the tail', () => {
    expect(explorerBrowseWorktreeSubtitleHint('C:\\Users\\me\\projects\\checkout')).toBe(
      '…/projects/checkout'
    )
  })

  it('tolerates blank and missing paths', () => {
    expect(explorerBrowseWorktreeSubtitleHint('   ')).toBeUndefined()
    expect(explorerBrowseWorktreeSubtitleHint(null)).toBeUndefined()
    expect(explorerBrowseWorktreeSubtitleHint(undefined)).toBeUndefined()
  })
})

describe('collectExplorerBotChatCandidateRows', () => {
  it('maps chat ids to catalog rows in order, skipping the panel id and dropped workspaces', () => {
    const rows = collectExplorerBotChatCandidateRows({
      activeWorktreeId: 'wt-active',
      chatWorktreeIds: new Set(['wt-active', 'wt-missing', 'wt-b', 'wt-a', 'wt-b']),
      findRow: (id) => (id === 'wt-a' || id === 'wt-b' ? row(id) : null)
    })
    expect(rows.map((entry) => entry.id)).toEqual(['wt-b', 'wt-a'])
  })

  it('returns no rows without an active worktree id', () => {
    const rows = collectExplorerBotChatCandidateRows({
      activeWorktreeId: null,
      chatWorktreeIds: new Set(['wt-a']),
      findRow: () => row('wt-a')
    })
    expect(rows.map((entry) => entry.id)).toEqual(['wt-a'])
  })
})

describe('collectExplorerBotChatBrowseChoices', () => {
  it('lists the bot home first, excludes its row, and orders chat worktrees by owner', () => {
    const active = row('wt-active', { displayName: '', branch: 'main' })
    const choices = collectExplorerBotChatBrowseChoices({
      activeWorktree: active,
      candidates: [active, row('wt-a', { displayName: 'A' }), row('wt-b', { displayName: 'B' })],
      isSameOwner: (candidate) => candidate.id !== 'wt-b'
    })
    expect(choices.map((choice) => choice.id)).toEqual([HOME_BROWSE_WORKTREE_ID, 'wt-a', 'wt-b'])
    expect(choices.map((choice) => choice.sameHost)).toEqual([true, true, false])
    expect(choices[0]).toMatchObject({ home: true, label: 'main' })
  })

  it('returns no choices without an active worktree', () => {
    expect(
      collectExplorerBotChatBrowseChoices({ activeWorktree: null, candidates: [row('wt-a')] })
    ).toEqual([])
  })
})
