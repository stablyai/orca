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

type EnvStub = (name: string, value: string | undefined) => void

/**
 * A caller behind a proxy that skips one intranet host, named in `NO_PROXY` only. Where env names
 * ignore case (Windows) `no_proxy` is that same variable: clearing it would clear `NO_PROXY` too,
 * and putting it back after the test would put back the wrong value.
 */
function stubCallerProxy(
  stub: EnvStub = (name, value) => vi.stubEnv(name, value),
  namesIgnoreCase = process.platform === 'win32'
): void {
  stub('HTTPS_PROXY', 'http://proxy.corp.test:8080')
  stub('NO_PROXY', 'intranet.corp.test')
  if (!namesIgnoreCase) {
    stub('no_proxy', undefined)
  }
}

/** Runs a child that exits 0 when both spellings skip loopback and the caller's intranet host. */
function runProxyCheck(): Promise<number> {
  const script = [
    'const both = [process.env.NO_PROXY, process.env.no_proxy]',
    "const ok = both.every((v) => (v || '').split(',').includes('127.0.0.1') && v.includes('intranet.corp.test'))",
    'process.exit(ok ? 0 : 5)'
  ].join(';')
  return runWithGatewayEnv(
    [process.execPath, '-e', script],
    ENV,
    process.cwd(),
    lease(10_000).lease
  )
}

/** `from` as Windows keeps it: one variable per name whatever its case, listed as first spelled. */
function caseInsensitiveEnv(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const vars = new Map<string, { name: string; value: string }>()
  for (const [name, value] of Object.entries(from)) {
    if (value !== undefined) {
      vars.set(name.toUpperCase(), { name, value })
    }
  }
  const find = (name: string | symbol) => vars.get(String(name).toUpperCase())
  return new Proxy<NodeJS.ProcessEnv>(
    {},
    {
      get: (_, name) => find(name)?.value,
      has: (_, name) => find(name) !== undefined,
      set: (_, name, value) => {
        vars.set(String(name).toUpperCase(), { name: find(name)?.name ?? String(name), value })
        return true
      },
      deleteProperty: (_, name) => vars.delete(String(name).toUpperCase()) || true,
      ownKeys: () => [...vars.values()].map(({ name }) => name),
      getOwnPropertyDescriptor: (_, name) => {
        const found = find(name)
        return found
          ? { value: found.value, writable: true, enumerable: true, configurable: true }
          : undefined
      }
    }
  )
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

  it("keeps loopback out of the caller's proxy, beside the hosts it already skips", async () => {
    stubCallerProxy()
    expect(await runProxyCheck()).toBe(0)
  })

  it('does the same where env names ignore case, as on Windows', async () => {
    const real = process.env
    const env = caseInsensitiveEnv(real)
    process.env = env
    try {
      const stub: EnvStub = (name, value) => {
        if (value === undefined) {
          delete env[name]
        } else {
          env[name] = value
        }
      }
      stubCallerProxy(stub, true)
      expect(env.no_proxy).toBe('intranet.corp.test')
      expect(await runProxyCheck()).toBe(0)
    } finally {
      process.env = real
    }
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
