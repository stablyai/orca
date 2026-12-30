import { expect, it } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  RuntimeAgentLaunchPreparation,
  type RuntimeAgentLaunchPreparationHost
} from './runtime-agent-launch-preparation'

function launchFixture(agent: 'claude' | 'codex', path: string) {
  const workspace = {
    id: `folder:${path}`,
    path,
    connectionId: null,
    folderWorkspace: null,
    repo: { id: 'repo', path, displayName: 'repo', badgeColor: '', addedAt: 1 }
  }
  const settings = {
    ...getDefaultSettings(path),
    automaticAccountSwitching: true,
    automaticAccountWeeklyPercent: 80
  }
  let selected = 'primary'
  const adapter = {
    switchBeforeLaunch: async () => {
      selected = 'backup'
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the planner's host and account ports are used.
  const host = {
    getStore: () => ({ getSettings: () => settings }),
    getRuntimeId: () => 'local',
    getAccounts: () => ({
      prepareHostAgentLaunch: async () => {},
      hostLaunchEnvFor: () => ({ ACCOUNT: selected })
    }),
    getAutomaticSwitchRuntime: () => ({ adapters: new Map([[agent, adapter]]) })
  } as unknown as RuntimeAgentLaunchPreparationHost
  const preparation = new RuntimeAgentLaunchPreparation(host)
  return { workspace, preparation }
}

it.each(['claude', 'codex'] as const)(
  'selects the host account for a bare %s command before assembling its environment',
  async (agent) => {
    const { workspace, preparation } = launchFixture(agent, process.cwd())
    const explicit = await preparation.resolveCreateOptions(workspace, {
      command: agent,
      launchAgent: agent
    })
    expect(explicit.env?.ACCOUNT).toBe('primary')
    const bare = await preparation.resolveCreateOptions(workspace, { command: agent })
    expect(bare.launchAgent).toBe(agent)
    expect(bare.env?.ACCOUNT).toBe('backup')
  }
)

it('keeps the host account for a Windows agent launch through a WSL shell or cwd', async () => {
  const platform = process.platform
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const { workspace, preparation } = launchFixture('codex', 'C:\\repo')
    const launch = async (shellOverride: string, cwd?: string) => {
      const result = await preparation.resolveCreateOptions(workspace, {
        startupAgent: 'codex',
        cwd,
        launchRuntime: { platform: 'win32', pty: { shellOverride, terminalWindowsWslDistro: null } }
      })
      return result.env?.ACCOUNT
    }
    expect(await launch('wsl.exe')).toBe('primary')
    expect(await launch('powershell.exe', '\\\\wsl$\\Ubuntu\\home\\dev')).toBe('primary')
    expect(await launch('powershell.exe')).toBe('backup')
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})
