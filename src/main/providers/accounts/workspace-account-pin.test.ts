import { describe, expect, it } from 'vitest'
import {
  assertHostAccountPinUpdates,
  assertRepoAccountPinUpdates,
  installWorkspaceAccountPinStore,
  pinnedAccountIdForLaunch,
  workspaceRunsOwnAccount,
  workspaceSavedHostAccountId,
  type WorkspaceAccountPinStore
} from './workspace-account-pin'

const settings = {
  claudeManagedAccounts: [
    { id: 'claude-ci-pool' },
    { id: 'claude-build-box-1' },
    { id: 'claude-wsl', managedAuthRuntime: 'wsl' }
  ],
  codexManagedAccounts: [
    { id: 'codex-ci-pool', managedHomePath: '/home/dev/.orca/codex/ci-pool' },
    { id: 'codex-unc', managedHomePath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.codex' }
  ]
}

function store(state: { repo?: object; meta?: object; folder?: object }): WorkspaceAccountPinStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fake store; resolution reads only the pin and account id fields set here.
  return {
    getRepoForHost: (id: string) => (id === 'acme-web' ? state.repo : undefined),
    peekWorktreeMetaForHost: (id: string) =>
      id === 'acme-web::/src/acme-web' ? state.meta : undefined,
    getFolderWorkspace: (id: string) => (id === 'notes' ? state.folder : undefined),
    getSettings: () => settings
  } as unknown as WorkspaceAccountPinStore
}

const WORKTREE = 'acme-web::/src/acme-web'

describe('workspaceSavedHostAccountId', () => {
  it('prefers the workspace pin, then the project pin, and only saved host accounts', () => {
    const project = { claudeAccountId: 'claude-ci-pool', codexAccountId: 'codex-ci-pool' }
    expect(workspaceSavedHostAccountId('claude', WORKTREE, store({ repo: project }))).toBe(
      'claude-ci-pool'
    )
    const own = store({ repo: project, meta: { claudeAccountId: 'claude-build-box-1' } })
    expect(workspaceSavedHostAccountId('claude', WORKTREE, own)).toBe('claude-build-box-1')
    expect(workspaceSavedHostAccountId('codex', WORKTREE, own)).toBe('codex-ci-pool')
    // Removed and WSL accounts follow the selection rather than launching the wrong home.
    for (const claudeAccountId of ['claude-removed', 'claude-wsl']) {
      expect(
        workspaceSavedHostAccountId('claude', WORKTREE, store({ meta: { claudeAccountId } }))
      ).toBeNull()
    }
    expect(
      workspaceSavedHostAccountId(
        'codex',
        WORKTREE,
        store({ repo: { codexAccountId: 'codex-unc' } })
      )
    ).toBeNull()
    expect(workspaceSavedHostAccountId('claude', WORKTREE, store({}))).toBeNull()
  })

  it('keeps a System default pin, which names no saved account', () => {
    const pinned = store({ repo: { codexAccountId: 'system-default' } })
    expect(workspaceSavedHostAccountId('codex', WORKTREE, pinned)).toBe('system-default')
  })

  it('reads a folder workspace by its bare id or its folder key', () => {
    const folder = store({ folder: { codexAccountId: 'codex-ci-pool' } })
    expect(workspaceSavedHostAccountId('codex', 'notes', folder)).toBe('codex-ci-pool')
    expect(workspaceSavedHostAccountId('codex', 'folder:notes', folder)).toBe('codex-ci-pool')
  })
})

describe('workspaceRunsOwnAccount', () => {
  it('keeps panes pinned to a removed account out of automatic switching, but not WSL ones', () => {
    const pane = { worktreeId: WORKTREE }
    const removed = store({ meta: { claudeAccountId: 'claude-removed' } })
    expect(workspaceRunsOwnAccount('claude', pane, removed)).toBe(true)
    expect(workspaceRunsOwnAccount('claude', { ...pane, wslDistro: 'Ubuntu' }, removed)).toBe(false)
    const wsl = store({ meta: { claudeAccountId: 'claude-wsl' } })
    expect(workspaceRunsOwnAccount('claude', pane, wsl)).toBe(false)
    expect(workspaceRunsOwnAccount('claude', pane, store({}))).toBe(false)
  })
})

describe('pinnedAccountIdForLaunch', () => {
  it('refuses a pin to a removed account instead of following the active one', () => {
    const isSaved = (id: string): boolean => id === 'codex-ci-pool'
    const launch = (codexAccountId: string): string | null =>
      pinnedAccountIdForLaunch(
        'codex',
        { worktreeId: WORKTREE },
        isSaved,
        store({ repo: { codexAccountId } })
      )
    expect(launch('codex-ci-pool')).toBe('codex-ci-pool')
    expect(launch('system-default')).toBe('system-default')
    expect(() => launch('codex-removed')).toThrow(
      expect.objectContaining({ reason: 'pinnedAccountUnavailable' })
    )
  })
})

describe('assertHostAccountPinUpdates', () => {
  it('refuses a pin on a host without account services, and still allows a clear', () => {
    const noAccounts = { getRepoForHost: () => undefined, peekWorktreeMetaForHost: () => undefined }
    expect(() =>
      assertHostAccountPinUpdates({ claudeAccountId: 'claude-ci-pool' }, {}, noAccounts)
    ).toThrow()
    expect(() =>
      assertHostAccountPinUpdates({ codexAccountId: null }, {}, noAccounts)
    ).not.toThrow()
  })

  it('refuses a newly chosen removed account, but lets the stored one be re-sent', () => {
    const host = store({})
    const removed = { claudeAccountId: 'claude-removed' }
    expect(() => assertHostAccountPinUpdates(removed, {}, host)).toThrow(/no longer saved/)
    expect(() => assertHostAccountPinUpdates(removed, removed, host)).not.toThrow()
    expect(() =>
      assertHostAccountPinUpdates({ claudeAccountId: 'system-default' }, {}, host)
    ).not.toThrow()
  })
})

describe('assertRepoAccountPinUpdates', () => {
  it('refuses a pin on an SSH project, and still allows a clear', () => {
    expect(() =>
      assertRepoAccountPinUpdates('ssh:devbox', { claudeAccountId: 'claude-ci-pool' }, {})
    ).toThrow(/SSH/)
    expect(() =>
      assertRepoAccountPinUpdates('ssh:devbox', { codexAccountId: null }, {})
    ).not.toThrow()
  })

  it('refuses a removed account on a local row with nothing stored yet', () => {
    installWorkspaceAccountPinStore(store({}))
    try {
      expect(() =>
        assertRepoAccountPinUpdates('local', { claudeAccountId: 'claude-removed' }, undefined)
      ).toThrow(/no longer saved/)
    } finally {
      installWorkspaceAccountPinStore(undefined)
    }
  })
})
