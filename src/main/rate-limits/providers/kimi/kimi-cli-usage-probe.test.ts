import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KimiHomeResolution } from '../../../kimi/kimi-runtime-home'
import { refreshKimiOAuthViaCli, type KimiCliProbeDeps } from './kimi-cli-usage-probe'

const home: KimiHomeResolution = { runtime: 'host', wslDistro: null, path: '/fake/kimi-home' }
const BOOT = JSON.stringify({ origin: 'http://127.0.0.1:4321', token: 'fake-ephemeral' })

class FakeChild extends EventEmitter {
  stdout = new EventEmitter()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  kill = vi.fn((signal?: NodeJS.Signals) => {
    if (this.dieOn === signal) {
      this.signalCode = signal ?? null
      this.emit('exit')
    }
    return true
  })
  dieOn: NodeJS.Signals | null = 'SIGTERM'
  boot(line = `${BOOT}\n`): void {
    this.stdout.emit('data', Buffer.from(line))
  }
}

function deps(child: FakeChild, extra: Partial<KimiCliProbeDeps> = {}): KimiCliProbeDeps {
  return {
    spawn: vi.fn(() => child),
    fetch: vi.fn(async () => new Response('{}', { status: 200 })),
    bootTimeoutMs: 50,
    sigkillAfterMs: 20,
    ...extra
  }
}

afterEach(() => vi.useRealTimers())

describe('refreshKimiOAuthViaCli', () => {
  it('boots kimi web, calls the oauth usage endpoint with the ephemeral bearer, then SIGTERMs', async () => {
    const child = new FakeChild()
    const d = deps(child)
    const pending = refreshKimiOAuthViaCli(home, { deps: d })
    await vi.waitFor(() => expect(d.spawn).toHaveBeenCalled())
    expect(vi.mocked(d.spawn!).mock.calls[0].slice(0, 2)).toEqual([
      'kimi',
      ['web', '--json', '--port', '0']
    ])
    child.boot(`banner\n${BOOT}\n`)
    await expect(pending).resolves.toEqual({ ok: true })
    const [url, init] = vi.mocked(d.fetch!).mock.calls[0]
    expect(url).toBe('http://127.0.0.1:4321/api/v1/oauth/usage')
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer fake-ephemeral')
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('refuses a boot line pointing off loopback', async () => {
    const child = new FakeChild()
    const d = deps(child)
    const pending = refreshKimiOAuthViaCli(home, { deps: d })
    await vi.waitFor(() => expect(d.spawn).toHaveBeenCalled())
    child.boot(`${JSON.stringify({ origin: 'http://evil.example', token: 't' })}\n`)
    await expect(pending).resolves.toEqual({ ok: false, reason: 'failed' })
    expect(d.fetch).not.toHaveBeenCalled()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('reports binary-missing on ENOENT', async () => {
    const child = new FakeChild()
    const pending = refreshKimiOAuthViaCli(home, { deps: deps(child) })
    await vi.waitFor(() => expect(child.listenerCount('error')).toBeGreaterThan(0))
    child.emit('error', Object.assign(new Error('spawn kimi ENOENT'), { code: 'ENOENT' }))
    await expect(pending).resolves.toEqual({ ok: false, reason: 'binary-missing' })
  })

  it('tears the child down with SIGKILL when boot times out and SIGTERM is ignored', async () => {
    const child = new FakeChild()
    child.dieOn = 'SIGKILL'
    const result = await refreshKimiOAuthViaCli(home, { deps: deps(child) })
    expect(result).toEqual({ ok: false, reason: 'failed' })
    expect(child.kill.mock.calls.map((c) => c[0])).toEqual(['SIGTERM', 'SIGKILL'])
  })

  it('tears the child down when the usage call fails', async () => {
    const child = new FakeChild()
    const d = deps(child, {
      fetch: vi.fn(async () => {
        throw new Error('boom')
      })
    })
    const pending = refreshKimiOAuthViaCli(home, { deps: d })
    await vi.waitFor(() => expect(d.spawn).toHaveBeenCalled())
    child.boot()
    await expect(pending).resolves.toEqual({ ok: false, reason: 'failed' })
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('shares one probe between concurrent callers for the same home', async () => {
    const child = new FakeChild()
    const d = deps(child)
    const a = refreshKimiOAuthViaCli(home, { deps: d })
    const b = refreshKimiOAuthViaCli(home, { deps: d })
    await vi.waitFor(() => expect(d.spawn).toHaveBeenCalled())
    child.boot()
    await expect(Promise.all([a, b])).resolves.toEqual([{ ok: true }, { ok: true }])
    expect(d.spawn).toHaveBeenCalledTimes(1)
  })
})
