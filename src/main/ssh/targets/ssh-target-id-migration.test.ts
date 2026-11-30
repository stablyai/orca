import { describe, it, expect } from 'vitest'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { TerminalTab } from '../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  migrateProjectGroupingOverrideSshTargetId,
  migrateUiHostScopeSshTargetId,
  migrateWorkspaceSessionSshTargetId
} from './ssh-target-id-migration'

const OLD_ID = 'ssh-1783337351840-ohabf0'
const NEW_ID = 'ssh-1783400000000-fresh1'

const makeTab = (overrides: Partial<TerminalTab> = {}): TerminalTab => ({
  id: 'tab1',
  ptyId: null,
  worktreeId: 'r1::/wt',
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1,
  ...overrides
})

const makeSession = (overrides: Partial<WorkspaceSessionState> = {}): WorkspaceSessionState => ({
  activeRepoId: null,
  activeWorktreeId: null,
  activeTabId: null,
  tabsByWorktree: {},
  terminalLayoutsByTabId: {},
  ...overrides
})

describe('migrateWorkspaceSessionSshTargetId', () => {
  it('re-encodes SSH pty ids embedded in tabs, layouts, and remote session ids', () => {
    const session = makeSession({
      tabsByWorktree: {
        'r1::/wt': [
          makeTab({ id: 'tab1', ptyId: `ssh:${OLD_ID}@@pty-3` }),
          makeTab({ id: 'tab2', ptyId: 'local-pty-7' }),
          makeTab({ id: 'tab3', ptyId: `ssh:other-target@@pty-1` })
        ]
      },
      terminalLayoutsByTabId: {
        tab1: {
          root: { type: 'leaf', leafId: 'leaf-1' },
          activeLeafId: 'leaf-1',
          expandedLeafId: null,
          ptyIdsByLeafId: { 'leaf-1': `ssh:${OLD_ID}@@pty-3` }
        }
      },
      remoteSessionIdsByTabId: {
        tab1: `ssh:${OLD_ID}@@pty-3`,
        tab3: `ssh:other-target@@pty-1`
      }
    })

    const migrated = migrateWorkspaceSessionSshTargetId(session, OLD_ID, NEW_ID)
    if (!migrated) {
      throw new Error('expected a migrated session')
    }

    const tabs = migrated.tabsByWorktree['r1::/wt']
    expect(tabs[0].ptyId).toBe(`ssh:${NEW_ID}@@pty-3`)
    expect(tabs[1].ptyId).toBe('local-pty-7')
    expect(tabs[2].ptyId).toBe(`ssh:other-target@@pty-1`)
    expect(migrated.terminalLayoutsByTabId.tab1.ptyIdsByLeafId).toEqual({
      'leaf-1': `ssh:${NEW_ID}@@pty-3`
    })
    expect(migrated.remoteSessionIdsByTabId).toEqual({
      tab1: `ssh:${NEW_ID}@@pty-3`,
      tab3: `ssh:other-target@@pty-1`
    })
  })
})

describe('migrateUiHostScopeSshTargetId', () => {
  const makeUi = (overrides: Partial<PersistedUIState>): PersistedUIState =>
    ({ ...overrides }) as PersistedUIState

  it('re-points scope, visible hosts, host order, and manual repo order', () => {
    const ui = makeUi({
      workspaceHostScope: `ssh:${OLD_ID}`,
      visibleWorkspaceHostIds: ['local', `ssh:${OLD_ID}`, `ssh:${NEW_ID}`],
      workspaceHostOrder: [`ssh:${OLD_ID}`, 'local'],
      manualRepoOrder: [
        { hostId: `ssh:${OLD_ID}`, repoId: 'remote-repo' },
        { hostId: `ssh:${NEW_ID}`, repoId: 'remote-repo' },
        { hostId: 'local', repoId: 'local-repo' }
      ]
    })

    expect(migrateUiHostScopeSshTargetId(ui, OLD_ID, NEW_ID)).toBe(true)
    expect(ui.workspaceHostScope).toBe(`ssh:${NEW_ID}`)
    expect(ui.visibleWorkspaceHostIds).toEqual(['local', `ssh:${NEW_ID}`])
    expect(ui.workspaceHostOrder).toEqual([`ssh:${NEW_ID}`, 'local'])
    expect(ui.manualRepoOrder).toEqual([
      { hostId: `ssh:${NEW_ID}`, repoId: 'remote-repo' },
      { hostId: 'local', repoId: 'local-repo' }
    ])
  })
})

describe('migrateProjectGroupingOverrideSshTargetId', () => {
  it('re-keys overrides from the old target to the new one', () => {
    const settings = {
      projectGroupingOverrides: {
        [`ssh:${OLD_ID}\0/home/me/orca`]: 'separate' as const,
        'local\0/Users/me/orca': 'repository' as const
      }
    }

    expect(migrateProjectGroupingOverrideSshTargetId(settings, OLD_ID, NEW_ID)).toBe(true)
    expect(settings.projectGroupingOverrides).toEqual({
      [`ssh:${NEW_ID}\0/home/me/orca`]: 'separate',
      'local\0/Users/me/orca': 'repository'
    })
  })
})
