import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeSpawnedChild } from '../../../shared/__fixtures__/fake-spawned-child'
import { runGenerationRequest } from '../agent-generation-request'
import { discoverCommitMessageModelsLocal } from '../commit-message-text-generation'
import { rememberManagedAgentRelease } from '../../managed-agent-cli/managed-agent-cli-registry'
import { cancelLocalGeneration } from './source-control-generation-lanes'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from './source-control-generation-limits'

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

async function spawnedBinary(
  agentId: 'claude' | 'opencode2',
  agentCommandOverride?: string
): Promise<string> {
  const spawned: string[] = []
  await runGenerationRequest({
    params: { agentId, model: 'sonnet', agentCommandOverride },
    prompt: 'Name this chat.',
    target: {
      kind: 'local',
      cwd: '/repo',
      env: { PATH: '/empty', HOME: '/home', CLAUDE_CODE_OAUTH_TOKEN: 'fixture' }
    },
    operation: 'conversation-name',
    spawnAgent: (input) => {
      spawned.push(input.binary)
      throw new Error('spawn stops here')
    }
  })
  return spawned[0]
}

describe('managed agent copies in text tasks', () => {
  afterEach(() => {
    vi.useRealTimers()
    rememberManagedAgentRelease('claude', null)
    rememberManagedAgentRelease('opencode2', null)
    lookup.mockReset()
    discoverySpawn.mockClear()
  })

  // #53795: chats ran Orca's copy while naming spawned a bare `opencode2` that PATH lacks.
  it.each([
    ['opencode2', process.platform === 'win32' ? 'opencode.exe' : 'opencode'],
    ['claude', process.platform === 'win32' ? 'claude.exe' : 'claude']
  ] as const)("runs Orca's %s when the user has none of their own", async (agent, executable) => {
    rememberManagedAgentRelease(agent, release)
    lookup.mockImplementation(async (name) => name)
    expect(await spawnedBinary(agent)).toBe(join(release, executable))
  })

  it("keeps the user's own install", async () => {
    rememberManagedAgentRelease('claude', release)
    const own = join('/task-home', '.local', 'bin', 'claude')
    lookup.mockResolvedValue(own)
    expect(await spawnedBinary('claude')).toBe(own)
  })

  it('stops when canceled during the lookup', async () => {
    rememberManagedAgentRelease('claude', release)
    const found = Promise.withResolvers<string>()
    lookup.mockReturnValue(found.promise)
    const spawnAgent = vi.fn()
    const run = runGenerationRequest({
      params: { agentId: 'claude', model: 'sonnet' },
      prompt: 'Write a commit message.',
      target: { kind: 'local', cwd: '/repo', env: { PATH: '/empty', HOME: '/home' } },
      operation: 'commit-message',
      spawnAgent
    })
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled())
    cancelLocalGeneration('commit-message', '/repo')
    found.resolve('claude')
    expect(await run).toMatchObject({ canceled: true })
    expect(spawnAgent).not.toHaveBeenCalled()
  })

  it('skips the lookup for a Command setting or without a managed copy', async () => {
    expect(await spawnedBinary('claude')).toBe('claude')
    rememberManagedAgentRelease('claude', release)
    expect(await spawnedBinary('claude', 'my-claude')).toBe('my-claude')
    expect(lookup).not.toHaveBeenCalled()
  })

  // #54240: the model picker probed a bare `opencode2` and reported the CLI missing.
  it("lists models from Orca's copy when the user has none of their own", async () => {
    rememberManagedAgentRelease('opencode2', release)
    lookup.mockImplementation(async (name) => name)
    await discoverCommitMessageModelsLocal('opencode2', { PATH: '/empty', HOME: '/home' })
    expect(discoverySpawn.mock.calls[0]?.[0].binary).toBe(
      join(release, process.platform === 'win32' ? 'opencode.exe' : 'opencode')
    )
    await discoverCommitMessageModelsLocal('opencode2', undefined, 'my-opencode')
    expect(discoverySpawn.mock.calls[1]?.[0].binary).toBe('my-opencode')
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

  it('bounds a stalled managed-binary lookup by the task execution deadline', async () => {
    vi.useFakeTimers()
    rememberManagedAgentRelease('claude', release)
    let seenSignal: AbortSignal | undefined
    lookup.mockImplementation((_name, options) => {
      seenSignal = options?.signal
      return new Promise<string>(() => {})
    })
    const spawnAgent = vi.fn()
    const run = runGenerationRequest({
      params: { agentId: 'claude', model: 'sonnet' },
      prompt: 'Write a commit message.',
      target: { kind: 'local', cwd: '/repo', env: { PATH: '/empty', HOME: '/home' } },
      operation: 'commit-message',
      spawnAgent
    })
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled())
    expect(seenSignal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(SOURCE_CONTROL_GENERATION_TIMEOUT_MS)
    expect(seenSignal?.aborted).toBe(true)
    expect(await run).toMatchObject({ success: false, errorCode: 'timedOut' })
    expect(spawnAgent).not.toHaveBeenCalled()
  })

  it('deducts managed-binary lookup elapsed time from the remaining execution budget', async () => {
    vi.useFakeTimers()
    rememberManagedAgentRelease('claude', release)
    const found = Promise.withResolvers<string>()
    lookup.mockReturnValue(found.promise)
    const child = createFakeSpawnedChild()
    child.kill.mockImplementation(() => {
      queueMicrotask(() => child.emit('close', null, 'SIGTERM'))
      return true
    })
    const spawnAgent = vi.fn(() => child)
    const run = runGenerationRequest({
      params: { agentId: 'claude', model: 'sonnet' },
      prompt: 'Write a commit message.',
      target: {
        kind: 'local',
        cwd: '/repo',
        env: { PATH: '/empty', HOME: '/home', CLAUDE_CODE_OAUTH_TOKEN: 'fixture' }
      },
      operation: 'commit-message',
      spawnAgent
    })
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(20_000)
    found.resolve('claude')
    await vi.waitFor(() => expect(spawnAgent).toHaveBeenCalledTimes(1))
    // 40s remain of the 60s budget, not another full 60s.
    await vi.advanceTimersByTimeAsync(SOURCE_CONTROL_GENERATION_TIMEOUT_MS - 20_000)
    // The user waited the whole budget, so the message names it rather than the 40s remainder.
    expect(await run).toMatchObject({
      success: false,
      errorCode: 'timedOut',
      error: 'Generation timed out after 60s.',
      errorParams: { seconds: 60 }
    })
  })
})
