import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn } = vi.hoisted(() => ({ httpFetch: vi.fn(), spawn: vi.fn() }))
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))

import { fetchCodexRateLimits } from './codex-fetcher'
import { clearCodexCredentialStoreSignedOut } from './codex-credential-store-signed-out-backoff'
import * as authPresence from './codex-auth-presence'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'

const homes: string[] = []
const SIGN_IN_MISSING = {
  error: { code: -32600, message: 'codex account authentication required to read rate limits' }
}
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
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
  clearCodexCredentialStoreSignedOut()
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
    spawn.mockImplementation(() => fakeAppServer(SIGN_IN_MISSING))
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

  it.each(['auto', 'keyring'])(
    'starts Codex at most once per backoff window for signed-out %s storage',
    async (mode) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      spawn.mockImplementation(() => fakeAppServer(SIGN_IN_MISSING))
      const codexHomePath = homeWithoutAuthJson(`cli_auth_credentials_store = "${mode}"\n`)
      const poll = () => fetchCodexRateLimits({ codexHomePath })

      const authProbe = vi.spyOn(authPresence, 'probeCodexAuthPresence')
      const gate = Promise.withResolvers<void>()
      const heldLock = withCodexHomeProcessLock(
        resolveCodexHomeProcessLockKey(codexHomePath),
        () => gate.promise
      )
      const concurrentPolls = Array.from({ length: 5 }, poll)
      try {
        await Promise.all(authProbe.mock.results.map((result) => result.value))
      } finally {
        gate.resolve()
      }
      await heldLock
      const concurrentResults = await Promise.all(concurrentPolls)
      expect(concurrentResults.every((result) => result.status === 'unavailable')).toBe(true)
      expect(spawn).toHaveBeenCalledTimes(1)

      for (let i = 0; i < 5; i++) {
        expect(await poll()).toMatchObject({ status: 'unavailable', error: 'Codex not signed in' })
        vi.advanceTimersByTime(30_000)
      }
      expect(spawn).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(5 * 60_000)
      await poll()
      await poll()
      expect(spawn).toHaveBeenCalledTimes(2)

      writeFileSync(
        join(codexHomePath, 'config.toml'),
        `cli_auth_credentials_store = "${mode}"\n# changed\n`
      )
      await poll()
      expect(spawn).toHaveBeenCalledTimes(3)
    }
  )
})
