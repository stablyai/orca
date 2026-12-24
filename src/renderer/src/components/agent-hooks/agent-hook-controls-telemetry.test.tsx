// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Toaster } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AgentStatusHooksSetting } from '@/components/settings/agents/behavior/AgentStatusHooksSetting'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type {
  AgentHookEdit,
  AgentHookNotice
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { eventSchemas } from '../../../../shared/telemetry/telemetry-event-registry'
import type { EventName } from '../../../../shared/telemetry/telemetry-event-classification'
import { AgentHookNotices } from './AgentHookNotices'

const originalApi = window.api

type Captured = { name: string; props: Record<string, unknown> }

function mountApp(options: {
  settings: GlobalSettings
  set?: (updates: Partial<GlobalSettings>) => Promise<GlobalSettings>
  setAgentHookEnabled?: (edit: AgentHookEdit) => Promise<AgentHookInstallStatus[]>
  detectedAgents?: TuiAgent[]
}) {
  let notify: (notice: AgentHookNotice) => void = () => {}
  const captured: Captured[] = []
  useAppStore.setState({
    settings: options.settings,
    ...(options.detectedAgents
      ? {
          localDetectedAgentIdsByContext: {
            [localAgentInventoryContextKey(undefined, true)]: options.detectedAgents
          }
        }
      : {})
  })
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      telemetryTrack: async (name: string, props: Record<string, unknown>) => {
        const schema = eventSchemas[name as EventName]
        expect(
          schema?.safeParse(props).success,
          `invalid telemetry ${name}: ${JSON.stringify(props)}`
        ).toBe(true)
        captured.push({ name, props })
        return true
      },
      settings: {
        ...originalApi?.settings,
        set:
          options.set ??
          (async (updates: Partial<GlobalSettings>) => ({
            ...useAppStore.getState().settings!,
            ...updates
          })),
        setAgentHookEnabled: options.setAgentHookEnabled ?? (async () => []),
        getAgentHookRows: async (agents: string[]) =>
          agents.map((agent) => ({ agent, present: true })),
        onAgentHooksChanged: () => () => {},
        onAgentHookNotice: (callback: typeof notify) => {
          notify = callback
          return () => {}
        }
      }
    },
    configurable: true,
    writable: true
  })

  const emitNotice = (notice: AgentHookNotice) => act(async () => notify(notice))
  return { captured, emitNotice }
}

function SettingsHarness() {
  const settings = useAppStore((state) => state.settings)!
  const updateSettings = useAppStore((state) => state.updateSettings)
  return (
    <TooltipProvider>
      <AgentHookNotices />
      <AgentStatusHooksSetting settings={settings} updateSettings={updateSettings} />
      <Toaster />
    </TooltipProvider>
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'api', { value: originalApi, configurable: true, writable: true })
})

it('reports both notice sources, all three buttons, confirmed notice turn-off, and no change on failed save', async () => {
  const newProfile: GlobalSettings = {
    ...getDefaultSettings('/qa'),
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled' }
  }
  let failSave = true
  const { captured, emitNotice } = mountApp({
    settings: newProfile,
    set: async (updates) => {
      if (failSave) {
        throw new Error('disk I/O error')
      }
      return { ...useAppStore.getState().settings!, ...updates }
    }
  })
  render(<SettingsHarness />)

  // First way the notice appears: first_launch with agent.
  await emitNotice({ kind: 'on', source: 'first_launch', agent: 'claude' })
  await screen.findByText('Live agent status is on')
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Settings › Agents' })))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Got it' })))

  // Second way the notice appears: switched_to_terminal without agent.
  await emitNotice({ kind: 'on', source: 'switched_to_terminal' })
  await screen.findByText('Live agent status is on')

  // Turn off with a failing save records the button click, not a setting change.
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn off' })))
  const tryAgain = await screen.findByRole('button', { name: 'Try again' })
  expect(captured.filter((e) => e.name === 'agent_hook_setting_changed')).toEqual([])

  // Retrying after the save works records one notice-sourced change.
  failSave = false
  await act(async () => fireEvent.click(tryAgain))
  await waitFor(() =>
    expect(captured.filter((e) => e.name === 'agent_hook_setting_changed')).toEqual([
      {
        name: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: false, source: 'notice' }
      }
    ])
  )
  errSpy.mockRestore()

  expect(captured).toEqual([
    {
      name: 'agent_hook_notice',
      props: { action: 'shown', source: 'first_launch', agent: 'claude' }
    },
    {
      name: 'agent_hook_notice',
      props: { action: 'settings', source: 'first_launch', agent: 'claude' }
    },
    {
      name: 'agent_hook_notice',
      props: { action: 'got_it', source: 'first_launch', agent: 'claude' }
    },
    {
      name: 'agent_hook_notice',
      props: { action: 'shown', source: 'switched_to_terminal' }
    },
    {
      name: 'agent_hook_notice',
      props: { action: 'turn_off', source: 'switched_to_terminal' }
    },
    {
      name: 'agent_hook_setting_changed',
      props: { target: 'all', enabled: false, source: 'notice' }
    }
  ])
})

it('reports per-agent row toggles only after confirmed saves and never duplicates retry:saved', async () => {
  const newProfile: GlobalSettings = {
    ...getDefaultSettings('/qa'),
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled' }
  }
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const responses: (() => Promise<AgentHookInstallStatus[]>)[] = [
    // 1. Failed save: no change event.
    async () => {
      throw new Error('disk full')
    },
    // 2. Confirmed save whose installer returned an error: one change event.
    async () => [
      {
        agent: 'codex',
        state: 'error',
        configPath: '/qa/.codex/hooks.json',
        managedHooksPresent: false,
        detail: 'parse',
        failureKind: 'parse'
      }
    ],
    // 3. Try again on the already-saved edit (retry: 'saved'): no duplicate change event.
    async () => []
  ]
  const { captured } = mountApp({
    settings: newProfile,
    detectedAgents: ['codex'],
    setAgentHookEnabled: async () => (responses.shift() ?? (async () => []))()
  })
  render(<SettingsHarness />)

  // Open the per-agent list.
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Agent status hooks' })))
  const codexSwitch = await screen.findByRole('switch', { name: 'Codex' })

  // 1. Failed save -> no change event.
  await act(async () => fireEvent.click(codexSwitch))
  await screen.findByRole('button', { name: 'Try again' })
  expect(captured).toEqual([])

  // 2. Retry unsaved -> save succeeds (even though installer failed) -> one change event.
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
  await waitFor(() =>
    expect(captured).toEqual([
      {
        name: 'agent_hook_setting_changed',
        props: { target: 'agent', agent: 'codex', enabled: false, source: 'settings' }
      }
    ])
  )
  await waitFor(() => expect(screen.getAllByRole('alertdialog')).toHaveLength(1))

  // 3. Retry saved installer failure -> no second change event.
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(captured).toHaveLength(1)

  // 4. New-profile main switch reports a settings-sourced 'all' change.
  await act(async () => fireEvent.click(screen.getByRole('switch', { name: 'Agent status hooks' })))
  await waitFor(() =>
    expect(captured).toEqual([
      {
        name: 'agent_hook_setting_changed',
        props: { target: 'agent', agent: 'codex', enabled: false, source: 'settings' }
      },
      {
        name: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: false, source: 'settings' }
      }
    ])
  )
  errSpy.mockRestore()
})

it('reports the existing-profile switch only when the save succeeds', async () => {
  const existingProfile: GlobalSettings = {
    ...getDefaultSettings('/qa'),
    agentStatusHooksEnabled: true
  }
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  let failSave = true
  const { captured } = mountApp({
    settings: existingProfile,
    set: async (updates) => {
      if (failSave) {
        throw new Error('disk I/O error')
      }
      return { ...useAppStore.getState().settings!, ...updates }
    }
  })
  render(<SettingsHarness />)

  const mainSwitch = screen.getByRole('switch', { name: 'Agent status hooks' })
  // Failed save emits nothing.
  await act(async () => fireEvent.click(mainSwitch))
  expect(captured).toEqual([])

  // Confirmed save emits one settings-sourced change.
  failSave = false
  await act(async () => fireEvent.click(mainSwitch))
  await waitFor(() =>
    expect(captured).toEqual([
      {
        name: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: false, source: 'settings' }
      }
    ])
  )
  errSpy.mockRestore()
})
