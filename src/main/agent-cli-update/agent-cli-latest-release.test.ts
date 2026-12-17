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

    const source = await agentCliUpdateDefinition('claude').latest('2.1.332', NPM_CLAUDE)
    expect(await latestAgentCliRelease(source)).toBe(version)
    expect(refreshPin).not.toHaveBeenCalled()
  })
})

it('looks up the published GJC nightly from the account channel and keeps its full version', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orca-gjc-release-'))
  try {
    writeFileSync(join(home, 'config.yml'), 'startup:\n  updateChannel: nightly\n')
    fetch.mockImplementation(async (url: string) =>
      url === 'https://api.github.com/repos/Yeachan-Heo/gajae-code/releases?per_page=40'
        ? Response.json([
            { tag_name: 'v0.24.0-nightly.20261218000100.210.ga5f', draft: true, prerelease: true },
            { tag_name: 'v0.23.1-beta.1', draft: false, prerelease: true },
            { tag_name: 'v0.23.0-nightly.20261218000000.209.ga3f', draft: false, prerelease: true }
          ])
        : new Response(null, { status: 404 })
    )
    const { latestReleaseFor } = await import('./agent-cli-update-plan')
    const { compareAppVersions, parseCliVersion } =
      await import('../../shared/app-lifecycle/identity/app-version')
    const installed = parseCliVersion('gjc/0.23.0-nightly.20261217000000.208.ga2f') ?? ''
    const latest = await latestReleaseFor(
      'gajae-code',
      {
        program: join(home, 'gjc'),
        realPath: join(home, 'gjc'),
        command: 'gjc',
        env: { GJC_CODING_AGENT_DIR: home },
        version: { prefixArgs: [], env: {} }
      },
      installed
    )
    expect(latest).toBe('0.23.0-nightly.20261218000000.209.ga3f')
    expect(compareAppVersions(latest ?? '', installed)).toBeGreaterThan(0)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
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
