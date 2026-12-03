import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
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
})
