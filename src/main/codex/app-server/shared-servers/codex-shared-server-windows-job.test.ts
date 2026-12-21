import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as CodexRelay from '../codex-app-server-relay'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import type { WindowsJobObjectApi } from '../../../windows/windows-job-object'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import {
  CodexSharedServerUncontainedError,
  CodexSharedServerWindowsJob
} from './codex-shared-server-windows-job'
import { chat, launch, withKnownVersion } from './codex-shared-server-pool-fixture'
import * as relayed from './codex-shared-server-relayed.test-fixture'

const relayControl = vi.hoisted(() => ({ refuseNext: false }))
const tempDirs: string[] = []

vi.mock('../codex-app-server-relay', async (original) => {
  const actual = await original<typeof CodexRelay>()
  const scripted = (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(
    actual
  )
  return {
    ...scripted,
    openRelayedCodexAppServer: vi.fn(async (l, relayAs, floor) => {
      if (relayControl.refuseNext) {
        relayControl.refuseNext = false
        return null
      }
      return scripted.openRelayedCodexAppServer(l, relayAs, floor)
    })
  }
})

/** A minimal Node child that writes its PID and answers Codex's initialize handshake over stdio. */
function fakeCodexLaunch() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-win-job-'))
  tempDirs.push(dir)
  const pidFile = join(dir, 'pid')
  const script = [
    "require('node:fs').writeFileSync(process.env.ORCA_TEST_PID_FILE, String(process.pid));",
    "const rl = require('node:readline').createInterface({ input: process.stdin });",
    "rl.on('line', (line) => {",
    '  const msg = JSON.parse(line);',
    "  if (msg.method === 'initialize') {",
    '    process.stdout.write(JSON.stringify({ id: msg.id, result: { userAgent: "test" } }) + "\\n");',
    '  }',
    '});'
  ].join('')
  return {
    launch: {
      command: process.execPath,
      args: ['-e', script],
      cwd: dir,
      env: { CODEX_HOME: dir, ORCA_TEST_PID_FILE: pidFile }
    },
    readChildPid: () => Number(readFileSync(pidFile, 'utf8'))
  }
}

function makeFakeJob(holdsCodex: boolean, rootPid: () => number) {
  const terminated: unknown[] = []
  const assigned: number[] = []
  const isInJobCalls: number[] = []
  const job = CodexSharedServerWindowsJob.create(
    {
      createKillOnCloseJob: () => ({ id: 'job' }),
      assignProcessToJob: (_job, pid) => {
        assigned.push(pid)
        return true
      },
      isProcessInJob: (_job, pid) => {
        isInJobCalls.push(pid)
        return holdsCodex || pid !== 999_999
      },
      terminateJob: (handle) => terminated.push(handle) > 0
    },
    async () => {
      const pid = rootPid()
      return [
        { pid, ppid: 1, name: 'cmd.exe' },
        { pid: 999_999, ppid: pid, name: 'codex.exe' }
      ]
    }
  )!
  return { job, terminated, assigned, isInJobCalls }
}

afterEach(() => {
  vi.useRealTimers()
  relayControl.refuseNext = false
  installProviderRelayRoute(null)
  relayed.resetScriptedRelays()
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Windows shared Codex server containment', () => {
  it('skips creating or checking an in-app Windows job when the daemon relays the server', async () => {
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const createJob = vi.fn(() => makeFakeJob(false, () => 0).job)
    const pool = withKnownVersion(new CodexSharedServerPool(undefined, async () => true, createJob))
    const conn = await pool.open(launch(), chat().handlers, {
      sessionId: 'win-relayed',
      skillRoots: []
    })
    expect(createJob).not.toHaveBeenCalled()
    expect(relayed.scriptedRelays()).toHaveLength(1)
    await conn.close()
  })

  it('runs direct-fallback Windows spawns inside a lazy job and checks containment only when not relayed', async () => {
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const child = fakeCodexLaunch()
    const fake = makeFakeJob(true, child.readChildPid)
    const createJob = vi.fn(() => fake.job)
    const pool = withKnownVersion(new CodexSharedServerPool(undefined, async () => true, createJob))
    relayControl.refuseNext = true
    const conn = await pool.open(child.launch, chat().handlers, {
      sessionId: 'win-fallback-ok',
      skillRoots: []
    })
    expect(createJob).toHaveBeenCalledTimes(1)
    expect(fake.assigned).toHaveLength(1)
    expect(fake.isInJobCalls).toEqual([conn.pid, 999_999])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await conn.close()
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(fake.terminated).toEqual([{ id: 'job' }]))
  })

  it('rejects a refused-relay direct fallback whose tree is outside the job and terminates its job', async () => {
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const child = fakeCodexLaunch()
    const fake = makeFakeJob(false, child.readChildPid)
    const createJob = vi.fn(() => fake.job)
    const pool = withKnownVersion(new CodexSharedServerPool(undefined, async () => true, createJob))
    relayControl.refuseNext = true
    await expect(
      pool.open(child.launch, chat().handlers, {
        sessionId: 'win-fallback-outside',
        skillRoots: []
      })
    ).rejects.toBeInstanceOf(CodexSharedServerUncontainedError)
    expect(fake.isInJobCalls).toContain(999_999)
    await vi.waitFor(() => expect(fake.terminated).toEqual([{ id: 'job' }]))
  })

  it('throws CodexSharedServerUncontainedError on direct fallback when no Windows job can be created', async () => {
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const child = fakeCodexLaunch()
    const pool = withKnownVersion(
      new CodexSharedServerPool(
        undefined,
        async () => true,
        () => null
      )
    )
    relayControl.refuseNext = true
    await expect(
      pool.open(child.launch, chat().handlers, {
        sessionId: 'win-fallback-no-job',
        skillRoots: []
      })
    ).rejects.toBeInstanceOf(CodexSharedServerUncontainedError)
  })

  it('uses suspended nested job launch when supported and rethrows ENOENT without fallback', () => {
    const calls: string[] = []
    const api: WindowsJobObjectApi = {
      createKillOnCloseJob: () => ({ id: 'job' }),
      assignProcessToJob: () => {
        calls.push('assign')
        return true
      },
      isProcessInJob: () => true,
      terminateJob: () => true,
      spawnSuspendedWithJobList: () => {
        calls.push('suspended')
        return { ok: false, step: 'search', code: 2 }
      },
      resumeSpawned: () => true,
      terminateSpawned: () => true
    }
    const job = CodexSharedServerWindowsJob.create(api)!
    expect(() => job.spawn({ program: process.execPath })).toThrow(
      expect.objectContaining({ code: 'ENOENT' })
    )
    expect(calls).toEqual(['suspended'])
  })
})
