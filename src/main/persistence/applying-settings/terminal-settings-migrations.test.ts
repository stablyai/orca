import { expect, it } from 'vitest'
import { buildKnownOrcaWorkspaceLayouts } from '../../../shared/worktree/visibility/ownership'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  buildWorkspaceDirHistoryForUpdate,
  normalizeLoadedWorkspaceDirSetting,
  stripRetiredGlobalSettings
} from './terminal-settings-migrations'

it("drops only an Antigravity Command whose program is Orca's deleted agy copy", () => {
  const orcaCopies = [
    '/Users/me/Library/Application\\ Support/orca/agent-runtimes/agy/1.5.16/agy',
    '"/home/me/.config/orca/agent-runtimes/agy/1.5.16/agy" --verbose',
    'NO_COLOR=1 /home/me/.config/orca/agent-runtimes/agy/1.5.16/agy',
    '& "C:\\Users\\me\\AppData\\Roaming\\orca\\agent-runtimes\\agy\\1.5.16\\agy.exe"'
  ]
  for (const antigravity of orcaCopies) {
    const stored = {
      agentCmdOverrides: { antigravity, claude: '/opt/claude' },
      antigravityManagedAgyEnabled: false,
      antigravityUsageEnabled: false
    }
    expect(stripRetiredGlobalSettings(stored)).toEqual({
      agentCmdOverrides: { claude: '/opt/claude' }
    })
  }
  for (const antigravity of [
    '/Users/me/.local/bin/agy',
    'agy --log-file /tmp/agent-runtimes/agy/1.5.16/agy'
  ]) {
    const own = { agentCmdOverrides: { antigravity } }
    expect(stripRetiredGlobalSettings(own)).toEqual(own)
  }
})

it('keeps usable worktree roots when an old profile has a broken root or history row', () => {
  const defaults = { workspaceDir: '/default', nestWorkspaces: true } as GlobalSettings
  const broken = JSON.parse(
    '{"workspaceDir":42,"workspaceDirHistory":[null,{"path":"  "},{"path":"/previous","nestWorkspaces":true}]}'
  )
  const loaded = { ...defaults, ...normalizeLoadedWorkspaceDirSetting(broken, defaults) }
  expect(buildKnownOrcaWorkspaceLayouts(loaded)).toEqual([
    { path: '/default', nestWorkspaces: true },
    { path: '/previous', nestWorkspaces: true }
  ])
  expect(buildWorkspaceDirHistoryForUpdate(loaded, { workspaceDir: '/next' })).toEqual([
    { path: '/previous', nestWorkspaces: true },
    { path: '/default', nestWorkspaces: true }
  ])
})

it('ignores a broken history container while keeping the current workspace available', () => {
  const defaults = { workspaceDir: '/default', nestWorkspaces: false } as GlobalSettings
  const loaded = {
    ...defaults,
    ...normalizeLoadedWorkspaceDirSetting(
      JSON.parse('{"workspaceDir":"/current","workspaceDirHistory":{}}'),
      defaults
    )
  }
  expect(buildKnownOrcaWorkspaceLayouts(loaded)).toEqual([
    { path: '/current', nestWorkspaces: false }
  ])
})
