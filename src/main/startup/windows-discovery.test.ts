import { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import {
  setDefaultWindowsTaskkillLauncher,
  startWindowsTreeKill
} from '@orca/process-host/windows-tree-kill'
import { readAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import { setWindowsDiscovery } from '../worker-thread-child-process/windows-discovery'
import {
  canSpawnOnWorkerThread,
  queryWindowsDiscovery
} from '../worker-thread-child-process/worker-thread-child-process'
import type {
  WorkerThreadChildEvent,
  WorkerThreadChildRequest
} from '../worker-thread-child-process/worker-thread-child-process-protocol'
import {
  invalidatePersistedWindowsPathCache,
  readPersistedWindowsPathSegments,
  readPersistedWindowsPathSegmentsAsync
} from '../pty/environment/windows-environment-path'
import { installMainProcessLaunchers } from './main-process-launchers'
import { captureLoginShellEnvironment } from './shell-environment/login-shell-environment'
import {
  _resetHydrateShellPathCache,
  hydrateShellPath,
  resolveProfileLoadingShell
} from './shell-environment/hydrate-shell-path'
import { createWindowsShellPathHydration } from './shell-environment/windows-shell-path-hydration'

vi.mock('../worker-threads/worker-thread-spawn', () => ({ spawnWorkerThread: () => transport }))

const platform = process.platform
const program = 'C:\\tools\\probe.exe'
const messages: WorkerThreadChildRequest[] = []
const transport = Object.assign(new EventEmitter(), {
  postMessage: (event: WorkerThreadChildRequest) => messages.push(event),
  unref: () => {},
  terminate: async () => 0
})
function send(event: WorkerThreadChildEvent): void {
  transport.emit('message', event)
}
function latest<T extends WorkerThreadChildRequest['type']>(type: T) {
  const message = messages.findLast(
    (item): item is Extract<WorkerThreadChildRequest, { type: T }> => item.type === type
  )
  if (!message) {
    throw new Error(`Missing ${type}`)
  }
  return message
}
function close(id: number, stdout = ''): void {
  if (stdout) {
    send({ type: 'stdout', id, chunk: Buffer.from(stdout) })
  }
  send({ type: 'close', id, code: 0, signal: null })
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '0')
  installMainProcessLaunchers()
  messages.length = 0
})
afterEach(() => {
  send({ type: 'ready' })
  transport.emit('exit', 1)
  setWindowsDiscovery()
  setDefaultWindowsTaskkillLauncher(null)
  setSyncSpawnBoundary()
  invalidatePersistedWindowsPathCache()
  _resetHydrateShellPathCache()
  Object.defineProperty(process, 'platform', { value: platform })
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('charges cold start against the deadline and withdraws a launch with no pid', async () => {
  const read = readAgentCliVersion({ program, timeoutMs: 500 })
  await vi.advanceTimersByTimeAsync(400)
  expect(messages).toEqual([])
  send({ type: 'ready' })
  await vi.advanceTimersByTimeAsync(100)
  const { id, spec } = latest('spawn')
  expect(spec.args).toEqual(['--version'])
  expect(latest('cancel-spawn').id).toBe(id)
  close(id)
  expect(await read).toEqual({ version: null })
})

it('keeps a null deadline until abort and never launches after a cold timeout', async () => {
  const abort = new AbortController()
  const waiting = readAgentCliVersion({
    program,
    timeoutMs: null,
    operation: { signal: abort.signal }
  })
  const timeout = readAgentCliVersion({ program, timeoutMs: 40 })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await timeout).toEqual({ version: null })
  abort.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  send({ type: 'ready' })
  expect(messages).toEqual([])
})

it('keeps an unavailable worker distinct from proven absence without a local retry', async () => {
  const read = readAgentCliVersion({ program })
  await vi.advanceTimersByTimeAsync(0)
  send({ type: 'ready' })
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
  expect(canSpawnOnWorkerThread()).toBe(false)
  expect(await read).toEqual({ version: null })
  expect(messages).toEqual([])
})

it('rejects lost replies and recovers after a worker dies mid-probe', async () => {
  const lost = queryWindowsDiscovery({ kind: 'registry' })
  send({ type: 'ready' })
  const read = readAgentCliVersion({ program })
  await vi.advanceTimersByTimeAsync(0)
  expect(latest('spawn').spec.program).toBe(program)
  transport.emit('exit', 1)
  await expect(lost).rejects.toThrow()
  expect(await read).toEqual({ version: null })
  const next = readAgentCliVersion({ program })
  await vi.advanceTimersByTimeAsync(0)
  send({ type: 'ready' })
  await vi.advanceTimersByTimeAsync(0)
  send({
    type: 'spawn-error',
    id: latest('spawn').id,
    error: { message: 'missing', code: 'ENOENT', syscall: 'spawn probe.exe' }
  })
  expect(await next).toEqual({ version: null, started: false })
})

it('expires a missed discovery reply without committing it to the next read', async () => {
  const lost = queryWindowsDiscovery({ kind: 'registry' })
  const id = latest('discover').id
  const expired = expect(lost).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(10_000)
  await expired
  const next = queryWindowsDiscovery({ kind: 'registry' })
  send({ type: 'discovered', id })
  send({ type: 'discovered', id: latest('discover').id, result: { kind: 'registry', reads: [] } })
  expect(await next).toEqual({ kind: 'registry', reads: [] })
})

it('keeps the previous machine hive when only the user hive is readable', async () => {
  expect(readPersistedWindowsPathSegments()).toEqual([])
  const read = readPersistedWindowsPathSegmentsAsync()
  function reply(machine: string | null, user: string): void {
    const { id, query } = latest('discover')
    expect(query.kind).toBe('registry')
    send({
      type: 'discovered',
      id,
      result: {
        kind: 'registry',
        reads: [
          { failed: !machine, segments: machine ? [machine] : [] },
          { failed: false, segments: [user] }
        ]
      }
    })
  }
  reply('machine', 'old')
  expect(await read).toEqual(['machine', 'old'])
  const refresh = readPersistedWindowsPathSegmentsAsync({ forceRefresh: true })
  reply(null, 'new')
  expect(await refresh).toEqual(['machine', 'new'])
})

it('gates probes on selection alone and drops a late configuration', async () => {
  const merged: string[][] = []
  const owner = createWindowsShellPathHydration({
    merge: (segments) => {
      merged.push(segments)
      return segments
    }
  })
  owner.configure('git-bash')
  const old = latest('discover').id
  const login = captureLoginShellEnvironment()
  const path = owner.hydrate('pwsh.exe')
  expect((await captureLoginShellEnvironment({ cachedOnly: true })).status).toBe('fallback')
  expect(messages.map((m) => m.type)).toEqual(['discover', 'discover'])
  send({
    type: 'discovered',
    id: latest('discover').id,
    result: { kind: 'shell', shell: 'C:\\new\\pwsh.exe', gitBashPath: null, fallback: null }
  })
  await vi.advanceTimersByTimeAsync(0)
  send({
    type: 'discovered',
    id: old,
    result: { kind: 'shell', shell: 'git-bash', gitBashPath: 'old', fallback: null }
  })
  const launches = messages.filter((m) => m.type === 'spawn')
  expect(launches).toHaveLength(2)
  for (const { id, spec } of launches) {
    expect(spec.program).toBe('C:\\new\\pwsh.exe')
    expect(spec.env?.ORCA_SHELL_PATH_PROBE).toBe('1')
    close(
      id,
      spec.args.join(' ').includes('__ORCA_SHELL_PATH__')
        ? '__ORCA_SHELL_PATH__new__ORCA_SHELL_PATH__'
        : '__ORCA_LOGIN_SHELL_ENV_START__{"V":"1"}__ORCA_LOGIN_SHELL_ENV_END__'
    )
  }
  await path
  expect((await login).env.V).toBe('1')
  expect(merged).toEqual([['new']])
  expect(resolveProfileLoadingShell()).toBe('C:\\new\\pwsh.exe')
})

it('discards both captures if the configured shell changes while they run', async () => {
  const merged: string[][] = []
  const owner = createWindowsShellPathHydration({
    merge: (segments) => {
      merged.push(segments)
      return segments
    }
  })
  const path = owner.hydrate('pwsh.exe')
  send({
    type: 'discovered',
    id: latest('discover').id,
    result: { kind: 'shell', shell: 'C:\\old\\pwsh.exe', gitBashPath: null, fallback: null }
  })
  const login = captureLoginShellEnvironment()
  await vi.advanceTimersByTimeAsync(0)
  const running = messages.filter((m) => m.type === 'spawn')
  expect(running).toHaveLength(2)
  owner.configure('cmd.exe')
  send({
    type: 'discovered',
    id: latest('discover').id,
    result: { kind: 'shell', shell: 'cmd.exe', gitBashPath: null, fallback: null }
  })
  await owner.whenReady()
  for (const { id } of running) {
    close(
      id,
      '__ORCA_SHELL_PATH__old__ORCA_SHELL_PATH____ORCA_LOGIN_SHELL_ENV_START__{"V":"old"}__ORCA_LOGIN_SHELL_ENV_END__'
    )
  }
  await path
  expect((await login).status).toBe('fallback')
  expect(merged).toEqual([])
})

it('withdraws slow shell captures and backs off only timed-out login fallbacks', async () => {
  const options = { shellOverride: 'C:\\slow\\pwsh.exe', refreshAfterMs: 10_000 }
  const first = captureLoginShellEnvironment(options)
  const id = latest('spawn').id
  await vi.advanceTimersByTimeAsync(5000)
  expect((await first).status).toBe('fallback')
  expect(latest('kill')).toMatchObject({ id, signal: 'SIGKILL' })
  close(id)
  await vi.advanceTimersByTimeAsync(54_999)
  await captureLoginShellEnvironment(options)
  expect(latest('spawn').id).toBe(id)
  await vi.advanceTimersByTimeAsync(1)
  await captureLoginShellEnvironment(options)
  expect(latest('spawn').id).not.toBe(id)
  close(latest('spawn').id)
  const path = hydrateShellPath({ shellOverride: options.shellOverride })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await path).toMatchObject({ failureReason: 'timeout' })
  expect(latest('kill').id).toBe(latest('spawn').id)
  close(latest('spawn').id)
})

it('waits for worker taskkill proof and bounds a lost close', async () => {
  const tree = startWindowsTreeKill(new ChildProcess(), 123, () => {})
  const { id, spec } = latest('spawn')
  expect(spec.program).toMatch(/System32\\taskkill.exe$/i)
  expect(spec.args).toEqual(['/pid', '123', '/t', '/f'])
  expect(tree.verdict()).toBe('live')
  close(id)
  expect(await tree.settled).toBe('exited')
  const exited = new ChildProcess()
  const cancelled = startWindowsTreeKill(exited, 789, () => {})
  exited.emit('exit', 0, null)
  expect(latest('cancel-spawn').id).toBe(latest('spawn').id)
  await vi.advanceTimersByTimeAsync(2000)
  expect(await cancelled.settled).toBe('unverifiable')
  const lost = startWindowsTreeKill(new ChildProcess(), 456, () => {})
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await lost.settled).toBe('unverifiable')
  expect(latest('kill').id).toBe(latest('spawn').id)
})
