import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { claudeUpdateChannel, fetch, invalidatePin, refreshPin, runProcess } = vi.hoisted(() => ({
  claudeUpdateChannel: vi.fn(),
  fetch: vi.fn(),
  invalidatePin: vi.fn(),
  refreshPin: vi.fn(),
  runProcess: vi.fn()
}))

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))
vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('../claude/managed-runtime/claude-managed-runtime', () => ({
  claudeUpdateChannel,
  CLAUDE_MANAGED_RUNTIME: {
    invalidatePin,
    refreshPin,
    pinWithFreshness: () => ({ value: { version: '2.1.339' }, fresh: true })
  }
}))

const NPM_CLAUDE = '/nvm/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe'
const NPM_TAGS: Record<string, string> = { stable: '2.1.332', latest: '2.1.337', next: '2.1.339' }

beforeEach(() => {
  vi.resetAllMocks()
  // Each case starts without the previous one's hourly answer.
  vi.resetModules()
  fetch.mockImplementation(async (url: string) => {
    const version = NPM_TAGS[url.split('/').at(-1) ?? '']
    return version
      ? new Response(JSON.stringify({ version }))
      : new Response('not found', { status: 404 })
  })
})

// `claude update` over an npm install installs npm's tag for the user's update channel.
describe('npm-installed Claude Code release', () => {
  it.each([
    ['latest', '2.1.337'],
    ['stable', '2.1.332']
  ])('follows the npm %s tag', async (channel, version) => {
    claudeUpdateChannel.mockResolvedValue(channel)
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')
    const { agentCliUpdateDefinition } = await import('./agent-cli-update-agents')

    const source = agentCliUpdateDefinition('claude').latest('2.1.332', NPM_CLAUDE)
    expect(await latestAgentCliRelease(source)).toBe(version)
    expect(refreshPin).not.toHaveBeenCalled()
  })
})

// formulae.brew.sh nests a formula's version where a cask's is top-level.
describe('Homebrew formula release', () => {
  it('reads the stable version brew upgrade installs', async () => {
    fetch.mockImplementation(async (url: string) =>
      url === 'https://formulae.brew.sh/api/formula/qwen-code.json'
        ? new Response(
            JSON.stringify({ name: 'qwen-code', versions: { stable: '0.30.0', head: null } })
          )
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'homebrew-formula', formula: 'qwen-code' })).toBe(
      '0.30.0'
    )
  })
})

describe('unified Grok/Cursor CLI release lookup', () => {
  const platform = process.platform
  let grokHome: string

  beforeEach(() => {
    grokHome = mkdtempSync(join(tmpdir(), 'orca-grok-unified-'))
    // win32 skips /etc/grok/requirements.toml so the host's own file is never read.
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    rmSync(grokHome, { recursive: true, force: true })
  })

  it('reads stable or alpha channel, honors overrides/mirrors, and falls back to GCS', async () => {
    fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('https://x.ai/cli/unified/')) {
        return new Response('unavailable', { status: 503 })
      }
      if (
        url.startsWith('https://storage.googleapis.com/grok-build-public-artifacts/cli/unified/')
      ) {
        return new Response('2.0.15\n')
      }
      if (url.startsWith('https://x.ai/cli/unified-alpha/')) {
        return new Response('2.0.18\n')
      }
      return new Response('not found', { status: 404 })
    })

    const { grokUnifiedFeed, grokUnifiedPointer, latestAgentCliRelease } =
      await import('./agent-cli-latest-release')
    const env = { GROK_HOME: grokHome }

    expect(grokUnifiedPointer('win32')).toBe('latest-windows')
    expect(grokUnifiedPointer('darwin')).toBe('latest')

    // Missing config defaults to stable unified and falls back to GCS when x.ai returns 503.
    expect(await latestAgentCliRelease({ kind: 'grok-unified', env })).toBe('2.0.15')

    // BOM-prefixed config with mixed-case channel selects the alpha feed.
    writeFileSync(join(grokHome, 'config.toml'), '\uFEFF[cli]\nchannel = "Unified-Alpha"\n')
    expect(await latestAgentCliRelease({ kind: 'grok-unified', env })).toBe('2.0.18')

    // GROK_UPDATE_CHANNEL overrides config.toml; requirements.toml outranks both.
    expect(await grokUnifiedFeed({ ...env, GROK_UPDATE_CHANNEL: 'unified' })).toBe('unified')
    writeFileSync(join(grokHome, 'requirements.toml'), '[cli]\nchannel = "unified-alpha"\n')
    expect(await grokUnifiedFeed({ ...env, GROK_UPDATE_CHANNEL: 'unified' })).toBe('unified-alpha')
    rmSync(join(grokHome, 'requirements.toml'))

    // Custom enterprise channels and managed_config.toml mirrors skip the public feed.
    writeFileSync(join(grokHome, 'config.toml'), '[cli]\nchannel = "enterprise"\n')
    expect(await latestAgentCliRelease({ kind: 'grok-unified', env })).toBeNull()

    writeFileSync(join(grokHome, 'config.toml'), '[cli]\nchannel = "unified"\n')
    writeFileSync(
      join(grokHome, 'managed_config.toml'),
      '[cli]\nartifact_base = "https://mirror.example/cli"\n'
    )
    expect(await latestAgentCliRelease({ kind: 'grok-unified', env })).toBeNull()
  })
})

// Each output is what a real Grok printed for `update --check --json`.
describe("Grok's own update check", () => {
  const answers: Record<string, { code: number; stdout?: string; stderr?: string }> = {
    // Native 1.0.110 on the enterprise channel, which is behind stable.
    '/native/grok': {
      code: 0,
      stdout:
        '{"currentVersion":"1.0.110","latestVersion":"1.0.100","updateAvailable":false,"installer":"internal","channel":"enterprise","autoUpdate":null,"error":null}\n'
    },
    '/unified/grok': {
      code: 0,
      stdout:
        '{"currentVersion":"2.0.15","installedVersion":"2.0.15","latestVersion":"2.0.21","updateAvailable":true}\n'
    },
    '/offline/grok': {
      code: 0,
      stdout:
        '{"currentVersion":"1.0.110","latestVersion":null,"updateAvailable":false,"installer":"internal","channel":"stable","autoUpdate":null,"error":"Couldn\'t reach the Grok CLI update server. Check your internet connection and try again."}\n'
    },
    '/refusing/grok': {
      code: 1,
      stderr:
        'Error: Grok is not updating: config defines no custom channel with binary = "agent-host"\n'
    }
  }

  it.each([
    ['/native/grok', '1.0.100'],
    ['/unified/grok', '2.0.21'],
    ['/offline/grok', null],
    ['/refusing/grok', null]
  ])('%s names %s', async (program, latest) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    runProcess.mockImplementation(async (spec: { program: string; args: string[] }) => ({
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      ...(spec.args.join(' ') === 'update --check --json'
        ? answers[spec.program]
        : { code: 2, stderr: 'error: unexpected argument' })
    }))
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(
      await latestAgentCliRelease({ kind: 'grok-update-check', program, installed: '1.0.110' })
    ).toBe(latest)
  })

  // A channel switch installs that channel's build, whose release the old build's answer is not.
  it('asks again once another build is installed', async () => {
    const said = ['1.0.112', '1.0.100']
    runProcess.mockImplementation(async () => ({
      code: 0,
      signal: null,
      stdout: `{"latestVersion":"${said.shift()}","error":null}\n`,
      stderr: '',
      timedOut: false
    }))
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')
    const check = { kind: 'grok-update-check', program: '/native/grok' } as const

    expect(await latestAgentCliRelease({ ...check, installed: '1.0.110' })).toBe('1.0.112')
    expect(await latestAgentCliRelease({ ...check, installed: '1.0.110' })).toBe('1.0.112')
    expect(await latestAgentCliRelease({ ...check, installed: '1.0.100' })).toBe('1.0.100')
  })

  // Grok takes over a minute where a feed never replies; checks behind the first must not each wait.
  it('stops waiting for a slow Grok once and reads its answer later', async () => {
    let finish!: (result: object) => void
    runProcess.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    const { grokUpdateCheckRelease } = await import('./grok-update-check')
    const source = { program: '/native/grok', installed: '1.0.110' }

    expect(await grokUpdateCheckRelease(source, false, 5)).toEqual({ value: null, fresh: false })
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: null,
      fresh: false
    })
    finish({
      code: 0,
      signal: null,
      stdout: '{"latestVersion":"1.0.112","error":null}\n',
      stderr: '',
      timedOut: false
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '1.0.112',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  // Otherwise an update that did what Grok's channel asks is reported as failed.
  it('never judges an update by an answer asked for before it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const says = (answer: object) => ({
      code: 0,
      signal: null,
      stdout: `${JSON.stringify(answer)}\n`,
      stderr: '',
      timedOut: false
    })
    let finishEarlier!: (result: object) => void
    runProcess
      .mockImplementationOnce(() => new Promise((resolve) => (finishEarlier = resolve)))
      .mockResolvedValueOnce(says({ latestVersion: '1.0.100' }))
      .mockResolvedValue(says({ latestVersion: null, error: 'offline' }))
    const { grokUpdateCheckRelease } = await import('./grok-update-check')
    const source = { program: '/native/grok', installed: '1.0.100' }

    const earlier = grokUpdateCheckRelease(source, false, 60_000)
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalled())
    const afterUpdate = grokUpdateCheckRelease(source, true, 60_000)
    finishEarlier(says({ latestVersion: '1.0.112' }))
    await earlier
    expect(await afterUpdate).toEqual({ value: '1.0.100', fresh: true })

    expect(await grokUpdateCheckRelease(source, true, 60_000)).toEqual({
      value: null,
      fresh: false
    })
  })
})

it('keeps a previous native pin displayable but never fresh when refreshing failed', async () => {
  const { latestAgentCliReleaseWithFreshness } = await import('./agent-cli-latest-release')
  refreshPin.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'))
  const source = { kind: 'claude' } as const
  expect(await latestAgentCliReleaseWithFreshness(source)).toEqual({
    value: '2.1.339',
    fresh: true
  })
  expect(await latestAgentCliReleaseWithFreshness(source)).toEqual({
    value: '2.1.339',
    fresh: false
  })
  expect((await latestAgentCliReleaseWithFreshness(source)).fresh).toBe(false)
})

describe('release lookup failure backoff', () => {
  const codexSource = { kind: 'github', repo: 'openai/codex', tagPrefix: 'rust-v' } as const
  it('marks a fallback stale throughout backoff even when invalidated', async () => {
    const { latestAgentCliReleaseWithFreshness, invalidateAgentCliReleaseCache } =
      await import('./agent-cli-latest-release')
    fetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ tag_name: 'rust-v0.170.0' })))
      .mockRejectedValueOnce(new Error('offline'))
    expect(await latestAgentCliReleaseWithFreshness(codexSource)).toEqual({
      value: '0.170.0',
      fresh: true
    })
    for (let i = 0; i < 2; i++) {
      invalidateAgentCliReleaseCache()
      expect(await latestAgentCliReleaseWithFreshness(codexSource)).toEqual({
        value: '0.170.0',
        fresh: false
      })
    }
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-11T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries after a minute on transient failure, caches successes hourly, and keeps the last release on refresh failure', async () => {
    fetch
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tag_name: 'rust-v0.169.1' })))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tag_name: 'rust-v0.170.0' })))

    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease(codexSource)).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 59_000)
    expect(await latestAgentCliRelease(codexSource)).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 1_000)
    expect(await latestAgentCliRelease(codexSource)).toBe('0.169.1')
    expect(fetch).toHaveBeenCalledTimes(2)

    // A successful lookup stays cached for the full hour.
    vi.setSystemTime(Date.now() + 59 * 60_000)
    expect(await latestAgentCliRelease(codexSource)).toBe('0.169.1')
    expect(fetch).toHaveBeenCalledTimes(2)

    // A failed refresh keeps the previous release and retries after 1 minute instead of another hour.
    vi.setSystemTime(Date.now() + 60_000)
    expect(await latestAgentCliRelease(codexSource)).toBe('0.169.1')
    expect(fetch).toHaveBeenCalledTimes(3)

    vi.setSystemTime(Date.now() + 60_000)
    expect(await latestAgentCliRelease(codexSource)).toBe('0.170.0')
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('backs off exponentially across repeated failures and caps at one hour', async () => {
    fetch.mockResolvedValue(new Response('rate limited', { status: 429 }))
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    const expectedBackoffMinutes = [1, 2, 4, 8, 16, 32, 60, 60]
    let calls = 0

    expect(await latestAgentCliRelease(codexSource)).toBeNull()
    calls += 1
    expect(fetch).toHaveBeenCalledTimes(calls)

    for (const minutes of expectedBackoffMinutes) {
      vi.setSystemTime(Date.now() + minutes * 60_000 - 1_000)
      expect(await latestAgentCliRelease(codexSource)).toBeNull()
      expect(fetch).toHaveBeenCalledTimes(calls)

      vi.setSystemTime(Date.now() + 1_000)
      expect(await latestAgentCliRelease(codexSource)).toBeNull()
      calls += 1
      expect(fetch).toHaveBeenCalledTimes(calls)
    }
  })

  it('invalidates healthy release caches and CLAUDE_MANAGED_RUNTIME without shortening backoff or dropping last value', async () => {
    fetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ tag_name: 'rust-v0.172.0' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tag_name: 'rust-v0.173.0' })))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tag_name: 'rust-v0.174.0' })))

    const { invalidateAgentCliReleaseCache, latestAgentCliRelease } =
      await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease(codexSource)).toBe('0.172.0')
    invalidateAgentCliReleaseCache()
    expect(invalidatePin).toHaveBeenCalledTimes(1)
    expect(await latestAgentCliRelease(codexSource)).toBe('0.173.0')

    // Failed refresh keeps last good release; invalidate during backoff never shortens 1m retry.
    invalidateAgentCliReleaseCache()
    expect(await latestAgentCliRelease(codexSource)).toBe('0.173.0')
    invalidateAgentCliReleaseCache()
    vi.setSystemTime(Date.now() + 59_000)
    expect(await latestAgentCliRelease(codexSource)).toBe('0.173.0')
    expect(fetch).toHaveBeenCalledTimes(3)
    vi.setSystemTime(Date.now() + 1_000)
    expect(await latestAgentCliRelease(codexSource)).toBe('0.174.0')
  })

  it('re-fetches before returning when invalidate happens during an in-flight lookup', async () => {
    let done!: (res: Response) => void
    fetch
      .mockImplementationOnce(() => new Promise<Response>((r) => (done = r)))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tag_name: 'rust-v0.173.0' })))
    const { invalidateAgentCliReleaseCache, latestAgentCliRelease } =
      await import('./agent-cli-latest-release')
    const first = latestAgentCliRelease(codexSource)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    invalidateAgentCliReleaseCache()
    const refreshed = latestAgentCliRelease(codexSource)
    done(new Response(JSON.stringify({ tag_name: 'rust-v0.172.0' })))
    expect(await Promise.all([first, refreshed])).toEqual(['0.172.0', '0.173.0'])
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

// Release lookups resolve the registry the host's npm is configured to use (#73466).
describe('npm registry release lookup', () => {
  let inheritedRegistry: string | undefined
  let inheritedUpperRegistry: string | undefined

  beforeEach(() => {
    // An inherited registry env var would bypass the mocked npm probe in these cases.
    inheritedRegistry = process.env.npm_config_registry
    inheritedUpperRegistry = process.env.NPM_CONFIG_REGISTRY
    delete process.env.npm_config_registry
    delete process.env.NPM_CONFIG_REGISTRY
  })

  afterEach(() => {
    if (inheritedRegistry === undefined) {
      delete process.env.npm_config_registry
    } else {
      process.env.npm_config_registry = inheritedRegistry
    }
    if (inheritedUpperRegistry === undefined) {
      delete process.env.NPM_CONFIG_REGISTRY
    } else {
      process.env.NPM_CONFIG_REGISTRY = inheritedUpperRegistry
    }
  })

  it('queries the registry `npm config get registry` reports', async () => {
    runProcess.mockImplementation(async ({ args }: { args: readonly string[] }) =>
      args[0] === 'config' && args[1] === 'get' && args[2] === 'registry'
        ? { code: 0, stdout: 'https://npm.corp.example/\n', stderr: '', timedOut: false }
        : { code: 1, stdout: '', stderr: 'nope', timedOut: false }
    )
    fetch.mockImplementation(async (url: string) =>
      url === 'https://npm.corp.example/opencode-ai/latest'
        ? new Response(JSON.stringify({ version: '1.9.9' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBe('1.9.9')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://npm.corp.example/opencode-ai/latest'
    ])
  })

  it('honors npm_config_registry and keeps public packages off the public registry', async () => {
    claudeUpdateChannel.mockResolvedValue('stable')
    fetch.mockImplementation(async (url: string) =>
      url === 'https://nexus.corp.example/@anthropic-ai%2fclaude-code/stable'
        ? new Response(JSON.stringify({ version: '2.1.400' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    process.env.npm_config_registry = 'https://nexus.corp.example/'
    try {
      expect(await latestAgentCliRelease({ kind: 'claude-npm' })).toBe('2.1.400')
    } finally {
      delete process.env.npm_config_registry
    }
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://nexus.corp.example/@anthropic-ai%2fclaude-code/stable'
    ])
    // npm resolves a scoped package's registry before the global one, so the scope key is asked
    // even when the environment names a registry; the env answer covers hosts that map no scope.
    expect(runProcess.mock.calls.map(([{ args }]) => args[2])).toEqual(['@anthropic-ai:registry'])
  })

  it('keeps the public registry when npm cannot answer, and warns with the package when a lookup fails', async () => {
    runProcess.mockResolvedValue({ code: 1, stdout: '', stderr: 'offline', timedOut: false })
    fetch.mockImplementation(async (url: string) => {
      if (url === 'https://registry.npmjs.org/opencode-ai/latest') {
        return new Response('gone', { status: 500 })
      }
      return new Response('not found', { status: 404 })
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    // Default installs keep today's answer.
    expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBeNull()
    const warned = warn.mock.calls.map((args) => args.map(String).join(' ')).join('\n')
    warn.mockRestore()
    // The enriched failure names the agent's package and tag, not just the lookup label.
    expect(warned).toContain('npm release lookup for opencode-ai@latest failed')
  })

  it('asks for the scoped registry before the global one', async () => {
    const configAnswers: Record<string, string> = {
      '@anthropic-ai:registry': 'https://claude.corp.example/',
      registry: 'https://npm.corp.example/'
    }
    runProcess.mockImplementation(async ({ args }: { args: readonly string[] }) => {
      const value = args[0] === 'config' && args[1] === 'get' ? configAnswers[args[2] ?? ''] : ''
      return value
        ? { code: 0, stdout: `${value}\n`, stderr: '', timedOut: false }
        : { code: 1, stdout: '', stderr: 'nope', timedOut: false }
    })
    fetch.mockImplementation(async (url: string) =>
      url === 'https://claude.corp.example/@anthropic-ai%2fclaude-code/stable'
        ? new Response(JSON.stringify({ version: '2.1.400' }))
        : new Response('not found', { status: 404 })
    )
    claudeUpdateChannel.mockResolvedValue('stable')
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'claude-npm' })).toBe('2.1.400')
    // The scoped mapping wins even though the global registry is also reachable.
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://claude.corp.example/@anthropic-ai%2fclaude-code/stable'
    ])
  })

  it('falls back to the global registry when the host maps no scope', async () => {
    runProcess.mockImplementation(async ({ args }: { args: readonly string[] }) =>
      args[0] === 'config' && args[1] === 'get' && args[2] === 'registry'
        ? { code: 0, stdout: 'https://npm.corp.example/\n', stderr: '', timedOut: false }
        : { code: 1, stdout: '', stderr: 'nope', timedOut: false }
    )
    fetch.mockImplementation(async (url: string) =>
      url === 'https://npm.corp.example/@anthropic-ai%2fclaude-code/latest'
        ? new Response(JSON.stringify({ version: '2.1.401' }))
        : new Response('not found', { status: 404 })
    )
    claudeUpdateChannel.mockResolvedValue('latest')
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'claude-npm' })).toBe('2.1.401')
  })

  it('rejects non-http registry answers and keeps the public fallback', async () => {
    runProcess.mockResolvedValue({
      code: 0,
      stdout: 'file:///tmp/npm-mirror\n',
      stderr: '',
      timedOut: false
    })
    fetch.mockImplementation(async (url: string) =>
      url === 'https://registry.npmjs.org/opencode-ai/latest'
        ? new Response(JSON.stringify({ version: '1.9.10' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBe('1.9.10')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://registry.npmjs.org/opencode-ai/latest'
    ])
  })

  it('rejects a non-http npm_config_registry and keeps the public fallback', async () => {
    fetch.mockImplementation(async (url: string) =>
      url === 'https://registry.npmjs.org/opencode-ai/latest'
        ? new Response(JSON.stringify({ version: '1.9.10' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    process.env.npm_config_registry = 'file:///tmp/npm-mirror'
    try {
      expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBe('1.9.10')
    } finally {
      delete process.env.npm_config_registry
    }
    // An unscoped package skips the scope probe; the invalid env answer falls through to asking npm.
    expect(runProcess.mock.calls.map(([{ args }]) => args[2])).toEqual(['registry'])
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://registry.npmjs.org/opencode-ai/latest'
    ])
  })

  it('keeps mirror path or query credentials out of failures and their logged cause', async () => {
    runProcess.mockResolvedValue({
      code: 0,
      stdout: 'https://artifacts.corp.example/artifactory/api/npm/npm-virtual?token=secret\n',
      stderr: '',
      timedOut: false
    })
    fetch.mockImplementation(async () => new Response('denied', { status: 403 }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBeNull()
    const warned = warn.mock.calls.map((args) => args.map(String).join(' ')).join('\n')
    warn.mockRestore()
    expect(runProcess).toHaveBeenCalledTimes(1)
    // npm asks for the scoped key of this unscoped package only via `registry`.
    const configKeys = runProcess.mock.calls.map(([{ args }]) => args[2])
    expect(configKeys).toEqual(['registry'])
    // Neither the warning nor its logged cause may carry the mirror's path or query credentials.
    expect(warned).toContain('npm release lookup for opencode-ai@latest failed')
    expect(warned).not.toContain('token=secret')
    expect(warned).not.toContain('/artifactory')
  })

  // npm asks a scoped package's `<scope>:registry` before the global registry, so a scope mapping
  // wins even when the environment names the public registry for everything else.
  it('resolves the scoped registry even when npm_config_registry names another registry', async () => {
    runProcess.mockImplementation(async ({ args }: { args: readonly string[] }) =>
      args[0] === 'config' && args[1] === 'get' && args[2] === '@anthropic-ai:registry'
        ? { code: 0, stdout: 'https://claude.corp.example/\n', stderr: '', timedOut: false }
        : { code: 1, stdout: '', stderr: 'nope', timedOut: false }
    )
    fetch.mockImplementation(async (url: string) =>
      url === 'https://claude.corp.example/@anthropic-ai%2fclaude-code/stable'
        ? new Response(JSON.stringify({ version: '2.1.402' }))
        : new Response('not found', { status: 404 })
    )
    claudeUpdateChannel.mockResolvedValue('stable')
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    process.env.npm_config_registry = 'https://registry.npmjs.org'
    try {
      expect(await latestAgentCliRelease({ kind: 'claude-npm' })).toBe('2.1.402')
    } finally {
      delete process.env.npm_config_registry
    }
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://claude.corp.example/@anthropic-ai%2fclaude-code/stable'
    ])
  })

  // String-concatenating after a registry URL that carries a query would fold the package and tag
  // into the query value instead of the pathname.
  it('appends the package and tag to the registry path without folding them into its query', async () => {
    runProcess.mockResolvedValue({
      code: 0,
      stdout: 'https://artifacts.corp.example/repo?token=secret\n',
      stderr: '',
      timedOut: false
    })
    fetch.mockImplementation(async (url: string) =>
      url === 'https://artifacts.corp.example/repo/opencode-ai/latest?token=secret'
        ? new Response(JSON.stringify({ version: '1.9.11' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBe('1.9.11')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://artifacts.corp.example/repo/opencode-ai/latest?token=secret'
    ])
  })

  it('reads the registry from an upper-case NPM_CONFIG_REGISTRY too', async () => {
    fetch.mockImplementation(async (url: string) =>
      url === 'https://nexus.corp.example/opencode-ai/latest'
        ? new Response(JSON.stringify({ version: '1.9.12' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    process.env.NPM_CONFIG_REGISTRY = 'https://nexus.corp.example/'
    try {
      expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBe('1.9.12')
    } finally {
      delete process.env.NPM_CONFIG_REGISTRY
    }
    expect(runProcess).not.toHaveBeenCalled()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://nexus.corp.example/opencode-ai/latest'
    ])
  })

  // The probe caps its answer at 1KB (maxOutputBytes), so a registry URL with a long token can
  // come back truncated; sending that prefix would quietly miss the configured registry.
  it('ignores a truncated registry answer and falls back to the public registry', async () => {
    runProcess.mockImplementation(async ({ args }: { args: readonly string[] }) =>
      args[0] === 'config' && args[1] === 'get' && args[2] === 'registry'
        ? {
            code: 0,
            stdout: 'https://npm.corp.example/?token=0123456789abcdef0123456789abcdef012345',
            stderr: '',
            timedOut: false,
            stdoutTruncated: true
          }
        : { code: 1, stdout: '', stderr: 'nope', timedOut: false }
    )
    fetch.mockImplementation(async (url: string) =>
      url === 'https://registry.npmjs.org/opencode-ai/latest'
        ? new Response(JSON.stringify({ version: '1.9.9' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBe('1.9.9')
    // The only registry read saw a truncated answer and was not sent as a URL.
    expect(runProcess.mock.calls.map(([{ args }]) => args[2])).toEqual(['registry'])
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://registry.npmjs.org/opencode-ai/latest'
    ])
  })

  // Trailing-slash trimming must not reach into the query: a token ending in `/` is token
  // material, and rewriting it would make an exact-token mirror reject the lookup.
  it('keeps a query value that ends in a slash when trimming the registry path', async () => {
    runProcess.mockResolvedValue({
      code: 0,
      stdout: 'https://artifacts.corp.example/repo?token=abc/\n',
      stderr: '',
      timedOut: false
    })
    fetch.mockImplementation(async (url: string) =>
      url === 'https://artifacts.corp.example/repo/opencode-ai/latest?token=abc/'
        ? new Response(JSON.stringify({ version: '1.9.13' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'npm', package: 'opencode-ai' })).toBe('1.9.13')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://artifacts.corp.example/repo/opencode-ai/latest?token=abc/'
    ])
  })

  // One deadline covers registry discovery and the metadata read: discovery can cost two npm
  // probes, and letting each add its own budget before the fetch would stretch a version check
  // past the settle-guarantee the release timeout exists for.
  it('gives up the whole npm lookup when discovery plus the read outlive the deadline', async () => {
    runProcess.mockImplementation(
      async ({ args, signal }: { args: readonly string[]; signal?: AbortSignal }) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () =>
            resolve({ code: 1, stdout: '', stderr: 'aborted', timedOut: false })
          )
          // A slow scoped probe keeps discovery busy until the deadline cuts in.
          void args
        })
    )
    fetch.mockImplementation(async () => {
      throw new Error('fetch must not start after the deadline passed')
    })
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    const started = Date.now()
    // A failed lookup answers null; the point is that it answers inside the deadline.
    expect(await latestAgentCliRelease({ kind: 'npm', package: '@scope/pkg' })).toBeNull()
    // The whole lookup settled at the release deadline instead of stacking two 5s probe budgets
    // on top of the fetch's 10s, and the aborted probe did not spawn a second process.
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  // A probe that resolves on abort lets discovery fall through its own signal guards onto a
  // fallback registry; the metadata read must still never start once the deadline has passed.
  it('never sends the metadata request when discovery settles past the deadline', async () => {
    runProcess.mockImplementation(
      async ({ args, signal }: { args: readonly string[]; signal?: AbortSignal }) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () =>
            resolve({ code: 0, stdout: 'https://late-fallback.example/\n', timedOut: false })
          )
          void args
        })
    )
    fetch.mockImplementation(async () => {
      throw new Error('fetch must not start after the deadline passed')
    })
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    const started = Date.now()
    expect(await latestAgentCliRelease({ kind: 'npm', package: '@scope/pkg' })).toBeNull()
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(fetch).not.toHaveBeenCalled()
  })

  // A deadline rejection carries no context of its own; the cached lookup's failure log is the
  // only place a silent npm lookup surfaces, so the deadline error names the package and tag.
  it('names the package and tag when the lookup deadline expires', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    runProcess.mockImplementation(
      async ({ signal }: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () =>
            resolve({ code: 1, stdout: '', stderr: 'aborted', timedOut: false })
          )
        })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    const started = Date.now()
    expect(await latestAgentCliRelease({ kind: 'npm', package: '@scope/pkg' })).toBeNull()
    expect(Date.now() - started).toBeLessThan(15_000)
    const message = String(warn.mock.calls[0]?.[1])
    expect(message).toContain('@scope/pkg@latest')
    expect(message).toContain('deadline')
    warn.mockRestore()
  })

  it('answers a npm lookup that settles inside the deadline', async () => {
    runProcess.mockImplementation(async ({ args }: { args: readonly string[] }) =>
      args[2] === 'registry'
        ? { code: 0, stdout: 'https://npm.corp.example/\n', stderr: '', timedOut: false }
        : { code: 1, stdout: '', stderr: 'nope', timedOut: false }
    )
    fetch.mockImplementation(async (url: string) =>
      url === 'https://npm.corp.example/@scope%2fpkg/latest'
        ? new Response(JSON.stringify({ version: '1.9.14' }))
        : new Response('not found', { status: 404 })
    )
    const { latestAgentCliRelease } = await import('./agent-cli-latest-release')

    expect(await latestAgentCliRelease({ kind: 'npm', package: '@scope/pkg' })).toBe('1.9.14')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://npm.corp.example/@scope%2fpkg/latest'
    ])
  })
})
