import { describe, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { openComposerJiraSettings } from './composer-jira-settings-link'

function deps(selected = true) {
  return {
    setActiveRuntimeEnvironmentPreference: vi.fn(async () => selected),
    openIntegrationsSettings: vi.fn()
  }
}

describe('openComposerJiraSettings', () => {
  it('opens Integrations for a relayed WSL host without switching the active runtime', async () => {
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'windows-desktop',
      hostEnvironmentId: 'wsl:Ubuntu'
    })
    const d = deps()
    await openComposerJiraSettings(relayedId, d)
    expect(d.setActiveRuntimeEnvironmentPreference).not.toHaveBeenCalled()
    expect(d.openIntegrationsSettings).toHaveBeenCalledTimes(1)
  })

  it('switches to a saved runtime host before opening Integrations', async () => {
    const d = deps()
    await openComposerJiraSettings('server-1', d)
    expect(d.setActiveRuntimeEnvironmentPreference).toHaveBeenCalledWith('server-1')
    expect(d.openIntegrationsSettings).toHaveBeenCalledTimes(1)
  })

  it('switches to local for a local source and stays put when the switch fails', async () => {
    const ok = deps()
    await openComposerJiraSettings(null, ok)
    expect(ok.setActiveRuntimeEnvironmentPreference).toHaveBeenCalledWith(null)
    expect(ok.openIntegrationsSettings).toHaveBeenCalledTimes(1)

    const failed = deps(false)
    await openComposerJiraSettings('server-1', failed)
    expect(failed.openIntegrationsSettings).not.toHaveBeenCalled()
  })
})
