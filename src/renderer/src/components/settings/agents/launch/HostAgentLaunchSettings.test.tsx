// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentLaunchSettingsCatalog } from './AgentLaunchSettingsCatalog'
import { mutateHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { HostAgentLaunchSettings } from './HostAgentLaunchSettings'

type HostFake = {
  reached: unknown[]
  reply: () => void
  refuse: () => void
  mutate?: ComponentProps<typeof AgentLaunchSettingsCatalog>['mutate']
}
const host = vi.hoisted((): HostFake => ({ reached: [], reply: () => {}, refuse: () => {} }))
const settings = { defaultTuiAgent: null, disabledTuiAgents: [], agentCmdOverrides: {} }

vi.mock('./AgentLaunchSettingsCatalog', () => ({
  AgentLaunchSettingsCatalog: (props: ComponentProps<typeof AgentLaunchSettingsCatalog>) => {
    host.mutate = props.mutate
    return null
  }
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    if (method === 'settings.mutateAgentLaunch') {
      host.reached.push(params)
      await new Promise<void>((resolve, reject) => {
        host.reply = resolve
        host.refuse = () => reject(new Error('refused'))
      })
    }
    return { settings }
  }
}))

afterEach(cleanup)

it('sends an edit left waiting, then a later one from elsewhere, after the first fails', async () => {
  const page = render(
    <HostAgentLaunchSettings
      environmentId="host"
      pairingRevision={1}
      hostName="Host"
      renderPermissions={() => null}
    />
  )
  await vi.waitFor(() => expect(host.mutate).toBeDefined())
  await act(async () => {
    void host.mutate?.({ type: 'default', agent: 'codex' }).catch(() => {})
    void host.mutate?.({ type: 'availability', agent: 'claude', enabled: false }).catch(() => {})
  })
  expect(host.reached).toEqual([{ type: 'default', agent: 'codex' }])

  page.unmount()
  // The composer's "Set as default", for the same host.
  void mutateHostAgentLaunchSettings(
    { environmentId: 'host', pairingRevision: 1 },
    { type: 'default', agent: 'claude' }
  )
  host.refuse()
  await vi.waitFor(() => expect(host.reached).toHaveLength(2))
  host.reply()

  await vi.waitFor(() =>
    expect(host.reached).toEqual([
      { type: 'default', agent: 'codex' },
      { type: 'availability', agent: 'claude', enabled: false },
      { type: 'default', agent: 'claude' }
    ])
  )
})
