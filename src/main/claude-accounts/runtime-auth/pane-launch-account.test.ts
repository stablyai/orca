import { afterEach, expect, it } from 'vitest'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import { customCliNamesClaudeFolder } from './pane-launch-account'

afterEach(() => {
  syncCustomCliProcessConfigs([])
})

function skipsSelectedAccount(folder: string, runtime: 'host' | 'wsl'): boolean {
  const env = { CLAUDE_CONFIG_DIR: folder }
  syncCustomCliProcessConfigs([
    { id: 'claude-work', name: 'Claude work', command: 'claude', args: [], env }
  ])
  return customCliNamesClaudeFolder(
    { ...env, ORCA_CUSTOM_CLI_AGENT_ID: 'claude-work' },
    { runtime }
  )
}

it('keeps the selected account when Claude would put its login in a project folder', () => {
  for (const folder of ['~', '~\\work', '$HOME/work', 'work']) {
    expect(skipsSelectedAccount(folder, 'host'), folder).toBe(false)
  }
  for (const folder of ['~/work', '$HOME/work', 'C:\\Users\\me\\work']) {
    expect(skipsSelectedAccount(folder, 'wsl'), folder).toBe(false)
  }
  expect(skipsSelectedAccount('~/work', 'host')).toBe(true)
  expect(skipsSelectedAccount('/home/me/work', 'host')).toBe(true)
  expect(skipsSelectedAccount('/home/me/work', 'wsl')).toBe(true)
})
