import { expect, it } from 'vitest'
import { createGlobalSettingsFixture } from '../../../shared/settings/global-settings-test-fixture'
import {
  normalizeLoadedWorkspaceDirSetting,
  stripRetiredGlobalSettings
} from './terminal-settings-migrations'
import { computeWorkspaceRoot } from '../../ipc/worktrees/paths/worktree-logic'

it('resolves a padded relative workspace directory to the clean folder inside the repo', () => {
  const defaults = createGlobalSettingsFixture()
  const { workspaceDir } = normalizeLoadedWorkspaceDirSetting(
    { workspaceDir: ' .orca/worktrees' },
    defaults
  )
  expect(workspaceDir).toBe('.orca/worktrees')
  expect(computeWorkspaceRoot('E:\\StudyNote', { workspaceDir: workspaceDir ?? '' })).toBe(
    'E:/StudyNote/.orca/worktrees'
  )
})

it('loads a padded relative workspace directory clean and keeps its old root in history', () => {
  const defaults = createGlobalSettingsFixture()
  const loaded = normalizeLoadedWorkspaceDirSetting({ workspaceDir: ' .orca/worktrees' }, defaults)
  expect(loaded.workspaceDir).toBe('.orca/worktrees')
  expect(loaded.workspaceDirHistory).toContainEqual({
    path: ' .orca/worktrees',
    nestWorkspaces: defaults.nestWorkspaces
  })
})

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
      experimentalTerminalAttention: true,
      experimentalRustTerminalHost: true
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

it('drops the retired first-bot card skip flag and keeps Enable bots as saved', () => {
  for (const botsEnabled of [true, false]) {
    const stored = { botsEnabled, botsOnboardingCardHidden: true }
    expect(stripRetiredGlobalSettings(stored)).toEqual({ botsEnabled })
  }
})
