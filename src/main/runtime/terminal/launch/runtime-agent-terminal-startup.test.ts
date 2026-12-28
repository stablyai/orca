import { expect, it } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  RuntimeAgentLaunchPreparation,
  type RuntimeAgentLaunchPreparationHost
} from './runtime-agent-launch-preparation'

it.each(['claude', 'codex'] as const)(
  'selects the host account for a bare %s command before assembling its environment',
  async (agent) => {
    const path = process.cwd()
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
