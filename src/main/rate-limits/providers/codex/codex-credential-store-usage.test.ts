import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn } = vi.hoisted(() => ({ httpFetch: vi.fn(), spawn: vi.fn() }))
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))

import { fetchCodexRateLimits } from './codex-fetcher'

const homes: string[] = []
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

function homeWithoutAuthJson(config: string): string {
  const home = mkdtempSync(join(tmpdir(), 'codex-credential-store-'))
  homes.push(home)
  writeFileSync(join(home, 'config.toml'), config)
  return home
}

/** A codex app-server that answers account/rateLimits/read with `reply`. */
function fakeAppServer(reply: { result?: unknown; error?: { code: number; message: string } }) {
  const child = Object.assign(new EventEmitter(), {
    pid: undefined,
    exitCode: 0,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: () => true,
    stdin: Object.assign(new EventEmitter(), {
      end: () => {},
      write: (line: string) => {
        const message: { id?: number; method: string } = JSON.parse(line)
        if (message.id === undefined) {
          return true
        }
        const response = message.method === 'initialize' ? { result: {} } : reply
        queueMicrotask(() =>
          child.stdout.emit(
            'data',
            Buffer.from(`${JSON.stringify({ id: message.id, ...response })}\n`)
          )
        )
        return true
      }
    })
  })
  return child
}

beforeEach(() => {
  spawn.mockReset()
  httpFetch.mockReset()
  httpFetch.mockRejectedValue(new Error('no network in tests'))
})

describe('Codex usage for a sign-in kept in the OS credential store', () => {
  it('reads limits through Codex when config uses the keyring and auth.json is absent', async () => {
    spawn.mockImplementation(() =>
      fakeAppServer({
        result: { rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300 } } }
      })
    )
    const result = await fetchCodexRateLimits({
      codexHomePath: homeWithoutAuthJson('cli_auth_credentials_store = "keyring"\n')
    })
    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(42)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('reports not signed in when Codex finds no sign-in in the credential store', async () => {
    spawn.mockImplementation(() =>
      fakeAppServer({
        error: {
          code: -32600,
          message: 'codex account authentication required to read rate limits'
        }
      })
    )
    const result = await fetchCodexRateLimits({
      codexHomePath: homeWithoutAuthJson('cli_auth_credentials_store = "auto"\n')
    })
    expect(result).toMatchObject({ status: 'unavailable', error: 'Codex not signed in' })
  })

  it('does not start Codex for file storage without auth.json', async () => {
    const result = await fetchCodexRateLimits({
      codexHomePath: homeWithoutAuthJson('cli_auth_credentials_store = "file"\n')
    })
    expect(result).toMatchObject({ status: 'unavailable', error: 'Codex not signed in' })
    expect(spawn).not.toHaveBeenCalled()
  })
})
