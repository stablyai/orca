import { expect, it } from 'vitest'
import { createGlobalSettingsFixture } from '../../../shared/settings/global-settings-test-fixture'
import { buildKnownOrcaWorkspaceLayouts } from '../../../shared/worktree/visibility/ownership'
import {
  buildWorkspaceDirHistoryForUpdate,
  normalizeLoadedWorkspaceDirSetting
} from './terminal-settings-migrations'

it.each([
  ['/data/orca/workspaces', '/home/test/orca/workspaces', '/home/test/repo'],
  ['D:/orca/workspaces', 'C:/orca/workspaces', 'C:/repo'],
  ['workspaces', 'old-workspaces', '/home/test/repo'],
  [' /data/orca/workspaces ', '/home/test/orca/workspaces', '/home/test/repo']
])(
  'preserves saved string history when loading %s and updating it again',
  (current, old, repoPath) => {
    // Given
    const defaults = createGlobalSettingsFixture({ workspaceDir: '/default/workspaces' })
    const saved = JSON.parse(
      JSON.stringify({
        workspaceDir: current,
        nestWorkspaces: false,
        workspaceDirHistory: [old, { path: 'nested-workspaces', nestWorkspaces: true }]
      })
    )

    // When
    const loaded = { ...defaults, ...normalizeLoadedWorkspaceDirSetting(saved, defaults) }
    const repo = { path: repoPath }
    const layouts = buildKnownOrcaWorkspaceLayouts(loaded, repo)
    const history = buildWorkspaceDirHistoryForUpdate(loaded, { workspaceDir: 'next-workspaces' })
    const reloaded = {
      ...defaults,
      ...normalizeLoadedWorkspaceDirSetting(JSON.parse(JSON.stringify(loaded)), defaults)
    }

    // Then
    expect(loaded.workspaceDirHistory?.slice(0, 2)).toEqual([
      { path: old, nestWorkspaces: false },
      { path: 'nested-workspaces', nestWorkspaces: true }
    ])
    expect(layouts.map((layout) => layout.path)).toContain(
      old === 'old-workspaces' ? '/home/test/repo/old-workspaces' : old
    )
    expect(history).toContainEqual({ path: old, nestWorkspaces: false })
    expect(history).toContainEqual({ path: loaded.workspaceDir, nestWorkspaces: false })
    expect(reloaded).toEqual(loaded)
    expect(saved.workspaceDirHistory[0]).toBe(old)
  }
)

it('uses the default nesting mode when saved string history has none', () => {
  // Given
  const defaults = createGlobalSettingsFixture({ nestWorkspaces: true })
  const saved = JSON.parse('{"workspaceDirHistory":["/old/workspaces"]}')

  // When
  const loaded = normalizeLoadedWorkspaceDirSetting(saved, defaults)

  // Then
  expect(loaded.workspaceDirHistory).toEqual([{ path: '/old/workspaces', nestWorkspaces: true }])
})
