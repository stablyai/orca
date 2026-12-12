import { beforeEach, describe, expect, it, vi } from 'vitest'
import { discoverCommitMessageModelsLocal } from '../commit-message-text-generation'

// The distros the leased running-list read reports as running; anything else is stopped.
const running = vi.hoisted(() => new Set<string>())
vi.mock('../../wsl/discovery/wsl-background-exec-gate', () => ({
  assertWslDistroRunningForExec: async (distro: string) => {
    if (!running.has(distro)) {
      throw Object.assign(new Error(`WSL distro ${distro} is stopped`), {
        code: 'WSL_DISTRO_STOPPED'
      })
    }
  }
}))

const spawnAgent = vi.hoisted(() =>
  vi.fn<(input: { binary: string; wslDistro?: string }) => never>(() => {
    throw new Error('spawn stops here')
  })
)
vi.mock('../execution/source-control-agent-launch', () => ({
  spawnSourceControlAgent: spawnAgent
}))
// Resolving the agent binary inside a WSL guest is itself a wsl.exe run.
const resolveBinary = vi.hoisted(() => vi.fn(async () => null))
vi.mock('../execution/managed-generation-binary', () => ({
  managedGenerationBinary: resolveBinary
}))

const wslProject = { cwd: '/home/qa/src/proj', wslDistro: 'Ubuntu' }

describe('model discovery for a WSL project', () => {
  beforeEach(() => {
    running.clear()
    spawnAgent.mockClear()
    resolveBinary.mockClear()
  })

  it('never runs anything in a stopped distro: a picker opening is not a start', async () => {
    const result = await discoverCommitMessageModelsLocal(
      'opencode2',
      undefined,
      undefined,
      wslProject
    )

    expect(result).toMatchObject({ success: false })
    expect(resolveBinary).not.toHaveBeenCalled()
    expect(spawnAgent).not.toHaveBeenCalled()
  })

  it('lists models in a running distro as before', async () => {
    running.add('Ubuntu')

    await discoverCommitMessageModelsLocal('opencode2', undefined, undefined, wslProject)

    expect(spawnAgent).toHaveBeenCalledTimes(1)
    expect(spawnAgent.mock.calls[0]?.[0].wslDistro).toBe('Ubuntu')
  })

  it('leaves native discovery ungated', async () => {
    await discoverCommitMessageModelsLocal('opencode2', { PATH: '/empty' }, undefined, {
      cwd: '/repo'
    })

    expect(spawnAgent).toHaveBeenCalledTimes(1)
  })
})
