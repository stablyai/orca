import { afterEach, describe, expect, it, vi } from 'vitest'

const openSettingsTarget = vi.fn()
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ openSettingsTarget }) } }))
vi.mock('sonner', () => ({ toast: { message: vi.fn() } }))

const { startUseInOrcaCloud } = await import('./use-in-orca-cloud')

describe('Use in Orca Cloud', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    openSettingsTarget.mockReset()
  })

  it("starts Orca Cloud's own sign-in for the agent and lands on Agent accounts › Orca Cloud", () => {
    const start = vi.fn(() => Promise.resolve())
    vi.stubGlobal('window', { api: { orcaCloudAgents: { start } } })
    startUseInOrcaCloud('codex')
    // The agent only: nothing from this computer's sign-in is sent.
    expect(start).toHaveBeenCalledWith({ agent: 'codex' })
    expect(openSettingsTarget).toHaveBeenCalledWith({
      pane: 'accounts',
      repoId: null,
      sectionId: 'accounts-orca-cloud'
    })
  })

  it('does nothing in a build without the Orca Cloud agents bridge', () => {
    vi.stubGlobal('window', { api: {} })
    startUseInOrcaCloud('claude')
    expect(openSettingsTarget).not.toHaveBeenCalled()
  })
})
