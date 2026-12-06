import { expect, it } from 'vitest'
import { buildKnownOrcaWorkspaceLayouts } from '../../../shared/worktree/visibility/ownership'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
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
      antigravityUsageEnabled: false,
      experimentalTerminalAttention: true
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
  const defaults = {
    ...getDefaultSettings('/home/me'),
    workspaceDir: '/default',
    nestWorkspaces: true
  }
  const broken = JSON.parse(
    '{"workspaceDir":42,"workspaceDirHistory":[null,{"path":"  "},{"path":"/unknown-mode"},{"path":"/previous","nestWorkspaces":true}]}'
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
  const defaults = {
    ...getDefaultSettings('/home/me'),
    workspaceDir: '/default',
    nestWorkspaces: false
  }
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

it('drops the retired first-bot card skip flag and keeps Enable bots as saved', () => {
  for (const botsEnabled of [true, false]) {
    const stored = { botsEnabled, botsOnboardingCardHidden: true }
    expect(stripRetiredGlobalSettings(stored)).toEqual({ botsEnabled })
  }
})
