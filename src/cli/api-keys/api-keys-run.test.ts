import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runWithGatewayEnv, type ApiKeyRunLease } from './api-keys-handlers'

const ENV = {
  WEATHER_KEY: 'orca-placeholder-send-through-WEATHER_KEY_BASE_URL',
  WEATHER_KEY_BASE_URL: 'http://127.0.0.1:1/token/api.weather.test'
}

function lease(
  renewEveryMs: number,
  onRenew = (): void => {}
): { lease: ApiKeyRunLease; events: string[] } {
  const events: string[] = []
  return {
    events,
    lease: {
      renewEveryMs,
      renew: async () => {
        events.push('renew')
        onRenew()
        return true
      },
      end: async () => {
        events.push('end')
      }
    }
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('runWithGatewayEnv', () => {
  it('renews the lease while the child runs, ends it once the child exits, and passes its code', async () => {
    // The child exits only after a renewal has happened, so no race between timers decides it.
    const dir = mkdtempSync(path.join(tmpdir(), 'orca-keys-run-'))
    const renewed = path.join(dir, 'renewed')
    const run = lease(5, () => writeFileSync(renewed, ''))
    const script = [
      `if (process.env.WEATHER_KEY_BASE_URL !== ${JSON.stringify(ENV.WEATHER_KEY_BASE_URL)}) process.exit(3)`,
      `setInterval(() => require('node:fs').existsSync(${JSON.stringify(renewed)}) && process.exit(7), 5)`,
      // Only bounds a run that never renews, so no child outlives the test.
      'setTimeout(() => process.exit(9), 10000)'
    ].join(';')
    try {
      const code = await runWithGatewayEnv(
        [process.execPath, '-e', script],
        ENV,
        process.cwd(),
        run.lease
      )
      expect(code).toBe(7)
      expect(run.events).toContain('renew')
      expect(run.events.filter((event) => event === 'end')).toHaveLength(1)
      expect(run.events.at(-1)).toBe('end')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'returns 128 plus the signal number for a program a signal ended',
    async () => {
      const run = lease(10_000)
      const code = await runWithGatewayEnv(
        [process.execPath, '-e', 'process.kill(process.pid, "SIGALRM")'],
        ENV,
        process.cwd(),
        run.lease
      )
      expect(code).toBe(128 + 14)
      expect(run.events).toEqual(['end'])
    }
  )

  it('returns 127 for a program that does not exist, and still ends the lease', async () => {
    const run = lease(10_000)
    const code = await runWithGatewayEnv(
      ['orca-no-such-program-xyz'],
      ENV,
      process.cwd(),
      run.lease
    )
    expect(code).toBe(127)
    expect(run.events).toEqual(['end'])
  })

  it("keeps loopback out of the caller's proxy, beside the hosts it already skips", async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.corp.test:8080')
    vi.stubEnv('NO_PROXY', 'intranet.corp.test')
    vi.stubEnv('no_proxy', undefined)
    const run = lease(10_000)
    const script = [
      'const both = [process.env.NO_PROXY, process.env.no_proxy]',
      "const ok = both.every((v) => (v || '').split(',').includes('127.0.0.1') && v.includes('intranet.corp.test'))",
      'process.exit(ok ? 0 : 5)'
    ].join(';')
    const code = await runWithGatewayEnv(
      [process.execPath, '-e', script],
      ENV,
      process.cwd(),
      run.lease
    )
    expect(code).toBe(0)
  })

  it('ends the lease when the spawn throws at once', async () => {
    const run = lease(10_000)
    // Node refuses an argument with a NUL byte before any process starts.
    const code = await runWithGatewayEnv(
      [process.execPath, 'a\u0000b'],
      ENV,
      process.cwd(),
      run.lease
    )
    expect(code).toBe(126)
    expect(run.events).toEqual(['end'])
  })
})
