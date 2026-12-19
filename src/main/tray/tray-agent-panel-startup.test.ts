import { describe, expect, it, vi } from 'vitest'
import { trayAgentPanelHostLabel } from './tray-agent-panel-startup'

vi.mock('../agent-hooks/server/agent-hook-server', () => ({ agentHookServer: {} }))
vi.mock('../ipc/runtime-environments/mobile-relay/runtime-environment-mobile-relay-hosts', () => ({
  createRuntimeEnvironmentMobileRelayHosts: () => ({})
}))
vi.mock('./tray-agent-panel-window', () => ({ configureTrayAgentPanel: () => {} }))
vi.mock('./system-tray', () => ({ applyWindowsTrayAgentPanelSetting: () => {} }))

function store(overrides: Record<string, string>) {
  return {
    getSettings: () => ({
      hostSettingOverrides: Object.fromEntries(
        Object.entries(overrides).map(([hostId, displayLabel]) => [hostId, { displayLabel }])
      )
    }),
    getSshTarget: () => undefined
  }
}

describe('trayAgentPanelHostLabel', () => {
  it('shows a renamed paired server by the name the user gave it', () => {
    expect(
      trayAgentPanelHostLabel('runtime:env-1', store({ 'runtime:env-1': 'Build box' }), 'dev-box')
    ).toBe('Build box')
  })

  it("uses the server's own name when the host was not renamed", () => {
    expect(trayAgentPanelHostLabel('runtime:env-1', store({}), 'dev-box')).toBe('dev-box')
  })

  it('has no label for this machine', () => {
    expect(trayAgentPanelHostLabel(null, store({}), 'dev-box')).toBeNull()
  })
})
