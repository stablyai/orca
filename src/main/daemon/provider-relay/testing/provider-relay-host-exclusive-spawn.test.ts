import { EventEmitter } from 'node:events'
import { execFileSync, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRelaySpawnSpec } from '../../protocol/daemon-provider-relay-protocol'
import {
  spawnManagedProviderProcess,
  type ManagedProviderProcess
} from '../../../provider-process/managed-provider-process'
import { installProviderOwnerScope } from '../../../provider-process/provider-process-spawn'
import * as windowsJobObject from '../../../windows/windows-job-object'
import { WindowsKillOnCloseJob } from '../../../windows/windows-kill-on-close-job'
import { ProviderRelayHost } from '../provider-relay-host'

type Exit = { code: number | null; signal: NodeJS.Signals | null }

/** An agent that runs until its close, which proves root and tree gone unless `unproven`. */
function runningAgent(unproven = false): ManagedProviderProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_420,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const listeners: ((exit: Exit) => void)[] = []
  let exitStatus: Exit | null = null
  let resolveExit = (): void => {}
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })
  const managed = {
    child,
    supervised: false,
    processless: false,
    get rootVerdict() {
      return exitStatus ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return exitStatus !== null
    },
    lastCloseResult: null,
    get exitStatus() {
      return exitStatus
    },
    exitPromise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (listener: (exit: Exit) => void) => void listeners.push(listener),
    close: async () => {
      if (unproven) {
        return { root: 'live', tree: 'unverifiable' }
      }
      if (!exitStatus) {
        exitStatus = { code: 0, signal: null }
        child.stdout.end()
        listeners.forEach((listener) => listener({ code: 0, signal: null }))
        resolveExit()
      }
      return { root: 'exited', tree: 'exited' }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay uses only these ManagedProviderProcess members.
  return managed as unknown as ManagedProviderProcess
}

describe('ProviderRelayHost.spawn for a chat that runs one agent at a time', () => {
  let dir = ''
  let host: ProviderRelayHost | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    await host?.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  async function start(opts?: {
    platform?: NodeJS.Platform
    unproven?: () => boolean
    onSpawn?: () => void
    adjust?: (agent: ManagedProviderProcess) => void
  }): Promise<{
    spawn: (
      chatKey: string,
      exclusive?: true,
      agent?: string,
      spawnFence?: ProviderRelaySpawnSpec['spawnFence']
    ) => ReturnType<ProviderRelayHost['spawn']>
    started: () => number
    stopAccepting: () => void
    relays: ProviderRelayHost
  }> {
    dir = await mkdtemp(join(tmpdir(), 'orca-relay-exclusive-'))
    let started = 0
    let accepting = true
    const relays = (host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      daemonInstance: 'start-a',
      platform: opts?.platform ?? 'linux',
      acceptsWork: () => accepting,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          started += 1
          opts?.onSpawn?.()
          const agent = runningAgent(opts?.unproven?.() ?? false)
          opts?.adjust?.(agent)
          return agent
        },
        reaper: () => ({
          capture: async () => {},
          reap: async () => (opts?.unproven?.() ? 'unverifiable' : 'exited'),
          treeVerdict: opts?.unproven?.() ? 'unverifiable' : 'exited',
          forcedReapAttempted: false
        })
      })
    }))
    const spec: ProviderRelaySpawnSpec = {
      command: '/usr/bin/agent',
      args: [],
      cwd: dir,
      env: {},
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    }
    return {
      spawn: (chatKey, exclusive, agent = 'claude', spawnFence) =>
        relays.spawn(
          { ...spec, ...(exclusive ? { exclusive } : {}), ...(spawnFence ? { spawnFence } : {}) },
          chatKey,
          undefined,
          agent
        ),
      started: () => started,
      stopAccepting: () => void (accepting = false),
      relays
    }
  }

  it('starts nothing beside an agent of the chat that is still running', async () => {
    const { spawn, started } = await start()
    expect(await spawn('chat-a', true)).toHaveProperty('relayId')

    expect(await spawn('chat-a', true)).toEqual({ refused: 'chat-running' })
    expect(started()).toBe(1)

    // Another chat, and a start that never asked for the chat to itself, are unaffected.
    expect(await spawn('chat-b', true)).toHaveProperty('relayId')
    expect(await spawn('chat-a')).toHaveProperty('relayId')
  })

  it('lets only one of two starts racing for a chat through', async () => {
    const { spawn, started } = await start()

    const results = await Promise.all([spawn('chat-a', true), spawn('chat-a', true)])

    expect(results.filter((result) => 'relayId' in result)).toHaveLength(1)
    expect(results.filter((result) => 'refused' in result)).toEqual([{ refused: 'chat-running' }])
    expect(started()).toBe(1)
  })

  it('starts again once the chat’s agent has ended', async () => {
    const { spawn, relays } = await start()
    const first = await spawn('chat-a', true)
    if (!('relayId' in first)) {
      throw new Error('first agent did not start')
    }

    expect(await relays.close(first.relayId, undefined)).toBe(true)

    expect(await spawn('chat-a', true)).toHaveProperty('relayId')
  })

  it('starts no second agent for a chat closed while its failed scope is cleaned up', async () => {
    const cleaning = Promise.withResolvers<void>()
    const cleaned = Promise.withResolvers<void>()
    const { spawn, started, relays } = await start({
      adjust: (agent) => {
        if (started() > 1) {
          return
        }
        const close = agent.close.bind(agent)
        const ready = Promise.reject(new Error('scope ended'))
        ready.catch(() => {})
        Object.assign(agent.child, { ready, scopeFailed: true })
        agent.close = async (grace) => {
          cleaning.resolve()
          await cleaned.promise
          return close(grace)
        }
      }
    })
    const fence = { instance: 'start-a', deadlineAtMs: Number.MAX_SAFE_INTEGER }
    const spawned = spawn('chat-a', true, 'claude', fence)
    await cleaning.promise

    const closed = relays.close(relays.list().relays[0].relayId, undefined)
    cleaned.resolve()

    expect(await spawned).toEqual({ refused: 'unavailable' })
    await closed.catch(() => {})
    expect(started()).toBe(1)
  })

  it('closes a pending Windows start without pid, ignores its late result, and accepts a new start', async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-relay-win-pending-'))
    vi.spyOn(windowsJobObject, 'windowsJobObjectApi').mockReturnValue({
      createKillOnCloseJob: () => ({ id: 'stub-job' }),
      assignProcessToJob: () => true,
      isProcessInJob: () => true,
      terminateJob: () => true,
      releaseJob: () => true,
      cancelSpawn: () => {}
    })
    let resumed = 0
    const lateResult: { deliver: (() => void) | null } = { deliver: null }
    let spawnCount = 0
    vi.spyOn(WindowsKillOnCloseJob, 'create').mockImplementation(() => {
      spawnCount += 1
      const attempt = spawnCount
      const stubJob = {
        unassigned: false,
        assignedBeforeRun: false,
        onRootCreated: undefined as (() => void) | undefined,
        rootHandleReleasedAtMs: null,
        terminated: false,
        holds: () => true,
        assign: () => true,
        release: () => true,
        terminate: () => {
          stubJob.terminated = true
          return true
        },
        spawn: () => {
          const ready = Promise.withResolvers<void>()
          ready.promise.catch(() => {})
          let settled = false
          const stdin = new PassThrough()
          const stdout = new PassThrough()
          const stderr = new PassThrough()
          const child = Object.assign(new EventEmitter(), {
            pid: undefined as number | undefined,
            stdin,
            stdout,
            stderr,
            connected: false,
            killed: false,
            exitCode: null as number | null,
            signalCode: null as NodeJS.Signals | null,
            ready: ready.promise,
            cancelStart: () => {
              if (child.pid !== undefined || settled) {
                return false
              }
              settled = true
              stdin.destroy()
              stdout.destroy()
              stderr.destroy()
              const error = Object.assign(new Error('Suspended process launch canceled'), {
                code: 'UNKNOWN'
              })
              ready.reject(error)
              child.emit('error', error)
              child.emit('close', null, null)
              return true
            },
            kill: () => {
              if (child.pid === undefined) {
                return child.cancelStart()
              }
              if (child.exitCode === null && child.signalCode === null) {
                child.killed = true
                child.signalCode = 'SIGTERM'
                stdout.end()
                stderr.end()
                child.emit('exit', null, 'SIGTERM')
                child.emit('close', null, 'SIGTERM')
              }
              return true
            }
          })
          if (attempt === 1) {
            lateResult.deliver = () => {
              if (settled) {
                return
              }
              child.pid = 42_421
              stubJob.assignedBeforeRun = true
              stubJob.onRootCreated?.()
              resumed += 1
              ready.resolve()
              child.emit('spawn')
            }
          } else {
            queueMicrotask(() => {
              child.pid = 42_422
              stubJob.assignedBeforeRun = true
              stubJob.onRootCreated?.()
              resumed += 1
              ready.resolve()
              child.emit('spawn')
            })
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies the ChildProcess members spawnManagedProviderProcess reads.
          return child as unknown as ChildProcess
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies the WindowsKillOnCloseJob surface ProviderRelayHost uses.
      return stubJob as unknown as WindowsKillOnCloseJob
    })

    const relays = (host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      daemonInstance: 'start-win',
      platform: 'win32',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: spawnManagedProviderProcess,
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'exited',
          treeVerdict: 'exited',
          forcedReapAttempted: false
        })
      })
    }))
    const spec: ProviderRelaySpawnSpec = {
      command: 'C:\\agent\\agent.exe',
      args: [],
      cwd: dir,
      env: {},
      exclusive: true,
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    }

    const firstSpawn = relays.spawn(spec, 'chat-win', undefined, 'claude')
    await expect.poll(() => relays.list().relays.length).toBe(1)
    const [pending] = relays.list().relays
    expect(pending).toMatchObject({ chatKey: 'chat-win', pid: null })

    expect(await relays.close(pending.relayId, undefined)).toBe(true)
    lateResult.deliver?.()
    expect(await firstSpawn).toMatchObject({ spawnError: { code: 'UNKNOWN' } })
    expect(resumed).toBe(0)

    const secondSpawn = await relays.spawn(spec, 'chat-win', undefined, 'claude')
    expect(secondSpawn).toMatchObject({ relayId: expect.any(String), pid: 42_422 })
    expect(resumed).toBe(1)
  })
})

describe.skipIf(process.platform === 'win32')('ProviderRelayHost.spawn in a systemd scope', () => {
  let dir = ''
  let host: ProviderRelayHost | undefined

  afterEach(async () => {
    installProviderOwnerScope(null)
    await host?.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  /** Real owner and agent; `scope` stands in for systemd-run, and all three note each time they run. */
  async function startThrough(scope: string, command: string) {
    dir = await mkdtemp(join(tmpdir(), 'orca-relay-scope-'))
    const [ran, wrapper] = [join(dir, 'ran'), join(dir, 'systemd-run')]
    const ownerExecutable = join(dir, 'orca-provider-exec')
    const owner = join(dir, 'owner')
    const source = resolve(__dirname, '../../../../../native/provider-exec/provider-exec.c')
    execFileSync('cc', ['-std=c11', '-O2', source, '-o', owner])
    const noted = `#!/bin/sh\necho owner >> '${ran}'\nexec '${owner}' "$@"\n`
    await writeFile(ownerExecutable, noted, { mode: 0o755 })
    await writeFile(wrapper, `#!/bin/sh\necho scope >> '${ran}'\n${scope}\n`, { mode: 0o755 })
    installProviderOwnerScope((file, args, env) => ({ file: wrapper, args: [file, ...args], env }))
    host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {}
    })
    const args = ['-c', `echo agent >> '${ran}'; exec cat`]
    const env = { PATH: '/usr/bin:/bin' }
    const spec = { command, args, cwd: dir, env, ownerExecutable, exclusive: true as const }
    const result = await host.spawn(spec, 'chat-a', undefined, 'claude')
    return { result, relay: host, spec, ran: () => readFile(ran, 'utf8') }
  }

  it('starts one agent without the scope when the scope ends before the agent', async () => {
    const { result, ran } = await startThrough('exit 1', '/bin/sh')

    expect(result).toHaveProperty('relayId')
    await expect.poll(ran).toBe('scope\nowner\nagent\n')
  })

  it('keeps the late owner gated and tries a scope again for the next agent', async () => {
    const { result, relay, spec, ran } = await startThrough(
      'if grep -q retired ran; then exec "$@"; fi; sleep 2; "$@"; echo retired >> ran',
      '/bin/sh'
    )

    expect(result).toHaveProperty('relayId')
    const first = 'scope\nowner\nagent\nowner\nretired\n'
    await expect.poll(ran, { timeout: 3000 }).toBe(first)

    expect(await relay.spawn(spec, 'chat-b', undefined, 'claude')).toHaveProperty('relayId')
    await expect.poll(ran).toBe(`${first}scope\nowner\nagent\n`)
  })

  it('never tries again once the scope reached the agent', async () => {
    const { result, ran } = await startThrough('exec "$@"', '/nonexistent/agent')

    expect(result).toMatchObject({ spawnError: { code: 'ENOENT' } })
    expect(await ran()).toBe('scope\nowner\n')
  })
})
