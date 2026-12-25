import { describe, expect, it, vi } from 'vitest'
import { resolveEnvironmentSelectorForStore } from './execution-host-flag'

vi.mock('../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [{ id: 'win-id', name: 'Windows' }]
}))

const noSshTargets = async () => []

describe('--environment naming a relayed WSL host', () => {
  it('keeps the host’s own id while the computer it runs on is paired here', async () => {
    const selector = 'relayed-wsl:win-id:wsl%3AUbuntu'
    expect(await resolveEnvironmentSelectorForStore(selector, noSshTargets)).toEqual({
      selector,
      id: selector
    })
  })

  it('refuses one whose computer is no longer paired here', async () => {
    await expect(
      resolveEnvironmentSelectorForStore('relayed-wsl:gone:wsl%3AUbuntu', noSshTargets)
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/no longer paired here/)
    })
  })
})
