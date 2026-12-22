import { expect, it } from 'vitest'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { noteAgentHookSettingsEdit, type FirstCliLaunchStore } from './first-cli-launch-hook-notice'
import { loadAgentHookEdit } from './agent-hook-birth-proof'

type Settings = Partial<GlobalSettings>

function profile(settings: Settings) {
  const store = {
    settings,
    getSettings: () => store.settings
  } satisfies FirstCliLaunchStore & { settings: Settings }
  return store
}

const awaiting = (): Settings => ({
  agentStatusHooksEnabled: true,
  agentHookAdmission: { version: 3, phase: 'awaiting_launch', selectedHookIds: ['claude'] }
})

it('reports failed installs only for agents switched to CLI or hooks turned on', async () => {
  const cli: Settings = {
    ...awaiting(),
    agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
    agentDefaultSurface: 'terminal'
  }
  const store = profile(cli)
  const installed: AgentHookInstallStatus = {
    agent: 'kimi',
    state: 'installed',
    configPath: '/qa/.kimi-code/config.toml',
    managedHooksPresent: true,
    detail: null
  }
  const broken: AgentHookInstallStatus = {
    agent: 'claude',
    state: 'error',
    configPath: '/qa/.claude/settings.json',
    managedHooksPresent: false,
    failureKind: 'parse',
    detail: 'Could not parse'
  }
  const optOut: AgentHookInstallStatus = {
    ...broken,
    agent: 'grok',
    state: 'not_installed',
    failureKind: undefined
  }
  const chat: Settings = { ...cli, agentDefaultSurface: 'chat' }
  const claudeCli: Settings = { ...chat, nativeChatProviders: { claude: false } }
  const off: Settings = { ...chat, agentStatusHooksEnabled: false }
  const report = async (before: Settings, after: Settings, explicit = false, now = after) => {
    const sent: AgentHookNotice[] = []
    const finish = noteAgentHookSettingsEdit(store, before, after, explicit)
    store.settings = now
    await finish([installed, broken, optOut], (notice) => sent.push(notice))
    return sent.flatMap((notice) => (notice.kind === 'settled' ? [notice.failed] : []))
  }

  expect(await report(off, chat, true)).toEqual([[broken, optOut]])
  expect(await report(chat, cli)).toEqual([[broken]])
  expect(await report(chat, claudeCli)).toEqual([[broken]])
  expect(await report(cli, cli)).toEqual([])
  expect(await report(chat, claudeCli, false, chat)).toEqual([])
  expect(await report(off, chat, true, off)).toEqual([[]])
})

it('reports failed removals once when the main switch goes off, only for a new profile', async () => {
  const on: Settings = {
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled' }
  }
  const off: Settings = { ...on, agentStatusHooksEnabled: false }
  const store = profile(off)
  const status = (agent: 'claude' | 'codex' | 'kimi', state: AgentHookInstallStatus['state']) => ({
    agent,
    state,
    configPath: `/qa/${agent}.json`,
    managedHooksPresent: state === 'installed',
    detail: null
  })
  const broken = status('claude', 'error')
  const leftover = status('codex', 'installed')
  const sent: AgentHookNotice[] = []
  const finish = noteAgentHookSettingsEdit(store, on, off)
  await finish([broken, leftover, status('kimi', 'not_installed')], (notice) => sent.push(notice))
  expect(sent).toEqual([
    {
      kind: 'settled',
      agents: ['claude', 'codex', 'kimi'],
      failed: [broken, leftover],
      enabled: false,
      origin: 'master'
    }
  ])

  // A profile without a version 3 record never gets a result to report.
  const edit = { agentStatusHooksEnabled: false }
  const existing = { getSettings: (): Settings => ({ agentStatusHooksEnabled: true }) }
  expect(loadAgentHookEdit(store, edit, null)).not.toBeNull()
  expect(loadAgentHookEdit(existing, edit, null)).toBeNull()
})
