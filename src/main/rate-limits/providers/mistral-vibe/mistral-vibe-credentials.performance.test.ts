import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { readMistralVibeCredential } from './mistral-vibe-credentials'
import { fetchMistralVibeRateLimits } from './mistral-vibe-usage-fetcher'

vi.mock('@orca/process-host', () => ({
  runProcess: vi.fn()
}))

const VALID_API_KEY = 'sk_test_1234567890abcdefghij'

function missResult(code: number) {
  return { code, signal: null, stdout: '', stderr: '', timedOut: false }
}

function hitResult(stdout: string) {
  return { code: 0, signal: null, stdout, stderr: '', timedOut: false }
}

// Guard #47180 (STA-31639): unconfigured Mistral Vibe must not spawn 3 serial keyring processes on automatic polls.
describe('Mistral Vibe keyring discovery budget', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.mocked(runProcess).mockReset()
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'vibe-cred-perf-'))
    tempDirs.push(dir)
    return dir
  }

  it('spawns 0 security processes on automatic refreshes without VIBE_HOME on macOS, while explicit refresh still probes', async () => {
    const root = await makeTempDir()
    const env = { VIBE_HOME: join(root, 'missing-darwin') }
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.mocked(runProcess).mockResolvedValue(missResult(44))

    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(0)

    // Explicit refresh bypasses the missing-home gate and checks all three Keychain slots.
    expect(await readMistralVibeCredential({ env, force: true })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(3)

    // Subsequent automatic refresh still avoids Keychain processes after an explicit miss.
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(3)

    // Once explicit refresh finds a key, subsequent automatic polls keep reading it even across transient errors.
    vi.mocked(runProcess).mockResolvedValueOnce(hitResult(`${VALID_API_KEY}\n`))
    expect(await readMistralVibeCredential({ env, force: true })).toEqual({
      status: 'ok',
      credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
    })
    expect(runProcess).toHaveBeenCalledTimes(4)

    vi.mocked(runProcess).mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: '',
      stderr: 'timeout',
      timedOut: true
    })
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'error' })
    expect(runProcess).toHaveBeenCalledTimes(5)

    vi.mocked(runProcess).mockResolvedValueOnce(hitResult(`${VALID_API_KEY}\n`))
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({
      status: 'ok',
      credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
    })
    expect(runProcess).toHaveBeenCalledTimes(6)
  })

  it('spawns 0 secret-tool processes on automatic refreshes without VIBE_HOME on Linux, while explicit refresh still probes', async () => {
    const root = await makeTempDir()
    const env = { VIBE_HOME: join(root, 'missing-linux') }
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    // secret-tool search exits 0 with empty stdout when nothing matches.
    vi.mocked(runProcess).mockResolvedValue(missResult(0))

    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(0)

    expect(await readMistralVibeCredential({ env, force: true })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(3)

    vi.mocked(runProcess).mockResolvedValueOnce(
      hitResult(`[/org/freedesktop/secrets/item/1]\nsecret = ${VALID_API_KEY}\n`)
    )
    expect(await readMistralVibeCredential({ env, force: true })).toEqual({
      status: 'ok',
      credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
    })
    expect(runProcess).toHaveBeenCalledTimes(4)

    // A failed secret-tool search (exit 1) is a transient error, never a cached miss overwriting confirmed state.
    vi.mocked(runProcess).mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: '',
      stderr: 'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY',
      timedOut: false
    })
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'error' })
    expect(runProcess).toHaveBeenCalledTimes(5)

    vi.mocked(runProcess).mockResolvedValueOnce(
      hitResult(`[/org/freedesktop/secrets/item/1]\nsecret = ${VALID_API_KEY}\n`)
    )
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({
      status: 'ok',
      credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
    })
    expect(runProcess).toHaveBeenCalledTimes(6)
  })

  it('caches keyring misses for an unchanged VIBE_HOME and re-probes on explicit refresh or config.toml changes', async () => {
    const vibeHome = await makeTempDir()
    const env = { VIBE_HOME: vibeHome }
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.mocked(runProcess).mockResolvedValue(missResult(0))

    // First automatic poll probes once because VIBE_HOME exists.
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(3)

    // Subsequent automatic poll reuses the cached miss with 0 additional subprocesses.
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(3)

    // Explicit refresh bypasses the cached miss even when VIBE_HOME is unchanged.
    expect(await readMistralVibeCredential({ env, force: true })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(6)

    // Automatic poll still reuses the cached miss after explicit miss.
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(6)

    // Writing config.toml invalidates the negative cache on the next automatic poll.
    await writeFile(join(vibeHome, 'config.toml'), 'active_model = "devstral-2"\n')
    vi.mocked(runProcess).mockResolvedValueOnce(
      hitResult(`[/org/freedesktop/secrets/item/1]\nsecret = ${VALID_API_KEY}\n`)
    )
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({
      status: 'ok',
      credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
    })
    expect(runProcess).toHaveBeenCalledTimes(7)
  })

  // Guards #75634 (STA-31683): cached keyring misses must expire so keyring-only sign-ins are picked up.
  it('expires cached keyring misses after the slow-cadence TTL while keeping unconfigured hosts at 0 processes', async () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.mocked(runProcess).mockResolvedValue(missResult(0))

    // Existing VIBE_HOME with unchanged files: cached within TTL, re-probed after 10 minutes.
    const vibeHome = await makeTempDir()
    const env = { VIBE_HOME: vibeHome }
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(3)

    now += 9 * 60_000
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(3)

    // Still empty at 10 minutes: re-probes once and refreshes the miss TTL.
    now += 60_000
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(6)

    now += 9 * 60_000
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({ status: 'missing' })
    expect(runProcess).toHaveBeenCalledTimes(6)

    // Adding a keyring-only API key without touching VIBE_HOME is picked up once TTL expires.
    now += 60_000
    vi.mocked(runProcess).mockResolvedValueOnce(
      hitResult(`[/org/freedesktop/secrets/item/1]\nsecret = ${VALID_API_KEY}\n`)
    )
    expect(await readMistralVibeCredential({ env, force: false })).toEqual({
      status: 'ok',
      credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
    })
    expect(runProcess).toHaveBeenCalledTimes(7)

    // Unconfigured host (missing VIBE_HOME, never confirmed) stays at 0 automatic spawns even past TTL.
    const missingEnv = { VIBE_HOME: join(vibeHome, 'never-configured') }
    vi.mocked(runProcess).mockClear()
    expect(await readMistralVibeCredential({ env: missingEnv, force: false })).toEqual({
      status: 'missing'
    })
    expect(await readMistralVibeCredential({ env: missingEnv, force: true })).toEqual({
      status: 'missing'
    })
    expect(runProcess).toHaveBeenCalledTimes(3)

    now += 60 * 60_000
    expect(await readMistralVibeCredential({ env: missingEnv, force: false })).toEqual({
      status: 'missing'
    })
    expect(runProcess).toHaveBeenCalledTimes(3)

    // A previously confirmed keyring-only user without VIBE_HOME who signs out re-probes after TTL.
    vi.mocked(runProcess).mockResolvedValueOnce(
      hitResult(`[/org/freedesktop/secrets/item/1]\nsecret = ${VALID_API_KEY}\n`)
    )
    expect(await readMistralVibeCredential({ env: missingEnv, force: true })).toEqual({
      status: 'ok',
      credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
    })
    expect(runProcess).toHaveBeenCalledTimes(4)

    expect(await readMistralVibeCredential({ env: missingEnv, force: false })).toEqual({
      status: 'missing'
    })
    expect(runProcess).toHaveBeenCalledTimes(7)

    now += 9 * 60_000
    expect(await readMistralVibeCredential({ env: missingEnv, force: false })).toEqual({
      status: 'missing'
    })
    expect(runProcess).toHaveBeenCalledTimes(7)

    now += 60_000
    vi.mocked(runProcess).mockResolvedValueOnce(
      hitResult(`[/org/freedesktop/secrets/item/1]\nsecret = ${VALID_API_KEY}\n`)
    )
    expect(await readMistralVibeCredential({ env: missingEnv, force: false })).toEqual({
      status: 'ok',
      credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
    })
    expect(runProcess).toHaveBeenCalledTimes(8)
  })

  it('stops after one ENOENT without caching unavailability and avoids keyring processes from fetchMistralVibeRateLimits', async () => {
    const vibeHome = await makeTempDir()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.mocked(runProcess).mockRejectedValueOnce(
      Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
    )

    expect(await readMistralVibeCredential({ env: { VIBE_HOME: vibeHome }, force: false })).toEqual(
      { status: 'missing' }
    )
    expect(runProcess).toHaveBeenCalledTimes(1)

    // Installing secret-tool later recovers automatically without requiring a manual refresh.
    vi.mocked(runProcess).mockResolvedValueOnce(
      hitResult(`[/org/freedesktop/secrets/item/1]\nsecret = ${VALID_API_KEY}\n`)
    )
    expect(await readMistralVibeCredential({ env: { VIBE_HOME: vibeHome }, force: false })).toEqual(
      {
        status: 'ok',
        credential: { kind: 'api-key', apiKey: VALID_API_KEY, source: 'keyring' }
      }
    )
    expect(runProcess).toHaveBeenCalledTimes(2)

    // Unconfigured fetchMistralVibeRateLimits without VIBE_HOME returns unavailable with 0 spawns.
    vi.mocked(runProcess).mockReset().mockResolvedValue(missResult(0))
    const originalVibeHome = process.env.VIBE_HOME
    const originalApiKey = process.env.MISTRAL_API_KEY
    process.env.VIBE_HOME = join(vibeHome, 'does-not-exist')
    delete process.env.MISTRAL_API_KEY
    try {
      const limits = await fetchMistralVibeRateLimits({ force: false })
      expect(limits.status).toBe('unavailable')
      expect(limits.usageMetadata?.failureKind).toBe('missing-credentials')
      expect(runProcess).toHaveBeenCalledTimes(0)
    } finally {
      if (originalVibeHome === undefined) {
        delete process.env.VIBE_HOME
      } else {
        process.env.VIBE_HOME = originalVibeHome
      }
      if (originalApiKey !== undefined) {
        process.env.MISTRAL_API_KEY = originalApiKey
      }
    }
  })
})
