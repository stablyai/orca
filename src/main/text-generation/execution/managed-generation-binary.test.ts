import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { discoverCommitMessageModelsLocal } from '../commit-message-text-generation'
import { rememberManagedAgentRelease } from '../../managed-agent-cli/managed-agent-cli-registry'

// Host install dirs are searched whatever PATH says, so the user's own install is a stub here.
const lookup = vi.hoisted(() =>
  vi.fn<
    (name: string, options?: { pathEnv?: string | null; signal?: AbortSignal }) => Promise<string>
  >()
)
vi.mock('../../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync: lookup
}))

const discoverySpawn = vi.hoisted(() =>
  vi.fn<(input: { binary: string }) => never>(() => {
    throw new Error('spawn stops here')
  })
)
vi.mock('./source-control-agent-launch', () => ({ spawnSourceControlAgent: discoverySpawn }))

const release = join('/managed', 'release')

describe('managed agent copies in text tasks', () => {
  afterEach(() => {
    vi.useRealTimers()
    rememberManagedAgentRelease('claude', null)
    rememberManagedAgentRelease('opencode2', null)
    lookup.mockReset()
    discoverySpawn.mockClear()
  })

  // Discovery spawns with useCwdForNative: false and shares native results across workspaces;
  // a relative PATH entry must never resolve an executable out of the checkout.
  it('never resolves the discovery binary inside the workspace checkout', async () => {
    rememberManagedAgentRelease('opencode2', release)
    const checkout = join('/checkout', 'repo')
    const pathEnvs: (string | null | undefined)[] = []
    lookup.mockImplementation(async (name, options) => {
      pathEnvs.push(options?.pathEnv)
      return name
    })
    await discoverCommitMessageModelsLocal(
      'opencode2',
      { PATH: ['.', '/empty'].join(delimiter), HOME: '/home' },
      undefined,
      { cwd: checkout }
    )
    expect(pathEnvs.length).toBeGreaterThan(0)
    for (const pathEnv of pathEnvs) {
      expect(pathEnv).not.toContain(checkout)
    }
  })
})
