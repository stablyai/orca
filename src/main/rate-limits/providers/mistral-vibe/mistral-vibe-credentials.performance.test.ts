import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { readMistralVibeCredential } from './mistral-vibe-credentials'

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
})
