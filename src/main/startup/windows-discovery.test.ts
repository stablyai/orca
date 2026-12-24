import { launchProcessSpecOnWindowsWorker } from '../git/command-runner/process-capture/process-spec-worker-launch'
import { buildLocalPreflightEnv } from '../ipc/preflight/preflight-local-env'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import { setDefaultWindowsTaskkillLauncher } from '@orca/process-host/windows-tree-kill'
import { readAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import { setWindowsDiscovery } from '../worker-thread-child-process/windows-discovery'
import { queryWindowsDiscovery } from '../worker-thread-child-process/worker-thread-child-process'
import type * as protocol from '../worker-thread-child-process/worker-thread-child-process-protocol'
import * as registry from '../pty/environment/windows-environment-path'
import { installMainProcessLaunchers } from './main-process-launchers'
import { captureLoginShellEnvironment as loginEnv } from './shell-environment/login-shell-environment'
import * as shellPath from './shell-environment/hydrate-shell-path'
import { createWindowsShellPathHydration } from './shell-environment/windows-shell-path-hydration'

vi.mock('../worker-threads/worker-thread-spawn', () => ({ spawnWorkerThread: () => transport }))

const platform = process.platform
const program = 'C:\\tools\\probe.exe'
const messages: protocol.WorkerThreadChildRequest[] = []
const launches = () => messages.filter((m) => m.type === 'spawn')
const tick = () => vi.advanceTimersByTimeAsync(0)
const transport = Object.assign(new EventEmitter(), {
  postMessage: (event: protocol.WorkerThreadChildRequest) => messages.push(event),
  unref: () => {},
  terminate: async () => 0
})
function send(event: protocol.WorkerThreadServerEvent): void {
  transport.emit('message', event)
}
function latest<T extends protocol.WorkerThreadChildRequest['type']>(type: T) {
  const message = messages.findLast(
    (item): item is Extract<protocol.WorkerThreadChildRequest, { type: T }> => item.type === type
  )
  assert.isDefined(message)
  return message
}
const loginOutput = (value: string) =>
  `__ORCA_LOGIN_SHELL_ENV_START__{"V":"${value}"}__ORCA_LOGIN_SHELL_ENV_END__`
const pathOutput = (path: string) => `__ORCA_SHELL_PATH__${path}__ORCA_SHELL_PATH__`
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
  registry.invalidatePersistedWindowsPathCache()
  shellPath._resetHydrateShellPathCache()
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
  const operation = { signal: abort.signal }
  const waiting = readAgentCliVersion({ program, timeoutMs: null, operation })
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
  await tick()
  send({ type: 'ready' })
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
  await expect(queryWindowsDiscovery({ kind: 'registry' })).rejects.toThrow()
  expect(await read).toEqual({ version: null })
  expect(messages).toEqual([])
  const git = { program: 'git.exe', args: ['status'] }
  for (const flag of ['1', '0']) {
    vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', flag)
    expect(launchProcessSpecOnWindowsWorker(git, undefined, () => {})).toBeTruthy()
    expect(latest('spawn').spec.program).toBe('git.exe')
    close(latest('spawn').id)
  }
})

it('rejects lost replies and recovers after a worker dies mid-probe', async () => {
  const lost = queryWindowsDiscovery({ kind: 'registry' })
  send({ type: 'ready' })
  const read = readAgentCliVersion({ program })
  await tick()
  expect(latest('spawn').spec.program).toBe(program)
  transport.emit('exit', 1)
  await expect(lost).rejects.toThrow()
  expect(await read).toEqual({ version: null })
  const next = readAgentCliVersion({ program })
  await tick()
  send({ type: 'ready' })
  await tick()
  const error = { message: 'missing', code: 'ENOENT', syscall: 'spawn probe.exe' }
  send({ type: 'spawn-error', id: latest('spawn').id, error })
  expect(await next).toEqual({ version: null, started: false })
})

it('expires a missed discovery reply without committing it to the next read', async () => {
  const lost = queryWindowsDiscovery({ kind: 'registry' })
  const id = latest('discover').id
  const expired = expect(lost).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(10_000)
  await expired
  expect(latest('cancel-discover').id).toBe(id)
  const next = queryWindowsDiscovery({ kind: 'registry' })
  send({ type: 'discovered', id })
  send({ type: 'discovered', id: latest('discover').id, result: { kind: 'registry', reads: [] } })
  expect(await next).toEqual({ kind: 'registry', reads: [] })
})

it('keeps the previous machine hive when only the user hive is readable', async () => {
  registry.invalidatePersistedWindowsPathCache()
  const first = buildLocalPreflightEnv([])
  const cold = await buildLocalPreflightEnv([], { useCachedWindowsPathOnly: true })
  expect(cold?.PATH).not.toContain('C:\\new-tool')
  expect(registry.readPersistedWindowsPathSegments()).toEqual([])
  const read = registry.readPersistedWindowsPathSegmentsAsync()
  function reply(machine: string | null, user: string): void {
    const { id, query } = latest('discover')
    expect(query.kind).toBe('registry')
    const hive = (value: string | null) => ({ failed: !value, segments: value ? [value] : [] })
    const reads = [hive(machine), hive(user)]
    send({ type: 'discovered', id, result: { kind: 'registry', reads } })
  }
  expect(messages.filter((m) => m.type === 'discover')).toHaveLength(1)
  reply('machine', 'C:\\new-tool')
  expect((await first)?.PATH).toContain('C:\\new-tool')
  expect(await read).toEqual(['machine', 'C:\\new-tool'])
  const refresh = registry.readPersistedWindowsPathSegmentsAsync({ forceRefresh: true })
  reply(null, 'new')
  expect(await refresh).toEqual(['machine', 'new'])
})

function replyShell(shell: string, id = latest('discover').id, gitBashPath: string | null = null) {
  send({ type: 'discovered', id, result: { kind: 'shell', shell, gitBashPath, fallback: null } })
}
function hydrationOwner() {
  const merge = vi.fn((segments: string[]) => segments)
  const owner = createWindowsShellPathHydration({ merge })
  return { owner, merged: merge.mock.calls }
}
it('gates probes on selection alone and drops a late configuration', async () => {
  const { merged, owner } = hydrationOwner()
  owner.configure('git-bash')
  const old = latest('discover').id
  const login = loginEnv()
  const path = owner.hydrate('pwsh.exe')
  expect((await loginEnv({ cachedOnly: true })).status).toBe('fallback')
  expect(messages.map((m) => m.type)).toEqual(['discover', 'cancel-discover', 'discover'])
  replyShell('C:\\new\\pwsh.exe')
  await tick()
  replyShell('git-bash', old, 'old')
  const spawned = launches()
  expect(spawned).toHaveLength(2)
  for (const { id, spec } of spawned) {
    expect(spec.program).toBe('C:\\new\\pwsh.exe')
    expect(spec.env?.ORCA_SHELL_PATH_PROBE).toBe('1')
    const pathProbe = spec.args.join(' ').includes('__ORCA_SHELL_PATH__')
    close(id, pathProbe ? pathOutput('new') : loginOutput('1'))
  }
  await path
  expect((await login).env.V).toBe('1')
  expect(merged.flat()).toEqual([['new']])
  expect(shellPath.resolveProfileLoadingShell()).toBe('C:\\new\\pwsh.exe')
})

it('discards both captures if the configured shell changes while they run', async () => {
  const { merged, owner } = hydrationOwner()
  const path = owner.hydrate('pwsh.exe')
  replyShell('C:\\old\\pwsh.exe')
  const login = loginEnv()
  await tick()
  const running = launches()
  expect(running).toHaveLength(2)
  owner.configure('cmd.exe')
  replyShell('cmd.exe')
  await owner.whenReady()
  for (const { id } of running) {
    close(id, pathOutput('old') + loginOutput('old'))
  }
  await path
  expect((await login).status).toBe('fallback')
  expect(merged).toEqual([])
})

it('drops the old shell when a switch fails, then loads the new one without being asked', async () => {
  const marked = () => {
    const path = Object.entries(process.env).find(([name]) => name.toLowerCase() === 'path')?.[1]
    return ['old-tool', 'new-tool'].filter((name) => path?.includes(name))
  }
  const owner = createWindowsShellPathHydration()
  const first = owner.hydrate('pwsh.exe')
  replyShell('C:\\old\\pwsh.exe')
  await tick()
  close(latest('spawn').id, pathOutput('old-tool'))
  await first
  expect(marked()).toEqual(['old-tool'])

  const failed = owner.hydrate('git-bash')
  transport.emit('exit', 1)
  await failed
  expect(marked()).toEqual([])
  expect(shellPath.resolveProfileLoadingShell()).toBeNull()

  await vi.advanceTimersByTimeAsync(1_000)
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe'
  replyShell('git-bash', undefined, bash)
  await tick()
  expect(latest('spawn').spec.program).toBe(bash)
  close(latest('spawn').id, pathOutput('new-tool'))
  await owner.whenReady()
  expect(marked()).toEqual(['new-tool'])

  const cmd = owner.hydrate('cmd.exe')
  await cmd
  expect(marked()).toEqual([])
})

it('withdraws slow shell captures and backs off only timed-out login fallbacks', async () => {
  const options = { shellOverride: 'C:\\slow\\pwsh.exe', refreshAfterMs: 10_000 }
  const first = loginEnv(options)
  const id = latest('spawn').id
  send({ type: 'spawn', id, pid: 42 })
  await vi.advanceTimersByTimeAsync(5000)
  expect((await first).status).toBe('fallback')
  expect(latest('kill')).toMatchObject({ id, signal: 'SIGKILL' })
  close(id)
  await vi.advanceTimersByTimeAsync(54_999)
  await loginEnv(options)
  expect(latest('spawn').id).toBe(id)
  await vi.advanceTimersByTimeAsync(1)
  await loginEnv(options)
  expect(latest('spawn').id).not.toBe(id)
  close(latest('spawn').id)
  const path = shellPath.hydrateShellPath({ shellOverride: options.shellOverride })
  await tick()
  send({ type: 'spawn', id: latest('spawn').id, pid: 43 })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await path).toMatchObject({ failureReason: 'timeout' })
  expect(latest('kill').id).toBe(latest('spawn').id)
  close(latest('spawn').id)
})

it('retries the preferred shell after congestion before either spawn acknowledgement', async () => {
  const preferred = 'C:\\queued\\pwsh.exe'
  shellPath.configureWindowsShellPathHydration(preferred, null, 'powershell.exe')
  const read = () => Promise.all([loginEnv({ keepCaptured: true }), shellPath.hydrateShellPath()])
  const first = read()
  await vi.advanceTimersByTimeAsync(10000)
  expect(messages.filter((m) => m.type === 'cancel-spawn')).toHaveLength(2)
  expect((await first)[0].status).toBe('fallback')
  const next = read()
  await tick()
  const spawned = launches()
  expect(spawned.map((m) => m.spec.program)).toEqual(Array(4).fill(preferred))
  for (const { id } of spawned) {
    close(id, pathOutput('bin') + loginOutput('1'))
  }
  expect((await next)[0].status).toBe('captured')
})

it('decodes split multi-byte UTF-8 PATH bytes across worker stdout chunks', async () => {
  const payload = Buffer.from(pathOutput('C:\\Users\\café\\bin;C:\\tools\\bin'), 'utf8')
  const splitAt = payload.indexOf(0xc3) + 1
  const read = shellPath.hydrateShellPath({ shellOverride: 'C:\\tools\\pwsh.exe' })
  await tick()
  const { id } = latest('spawn')
  send({ type: 'stdout', id, chunk: payload.subarray(0, splitAt) })
  send({ type: 'stdout', id, chunk: payload.subarray(splitAt) })
  send({ type: 'close', id, code: 0, signal: null })
  expect(await read).toEqual({
    ok: true,
    segments: ['C:\\Users\\café\\bin', 'C:\\tools\\bin'],
    failureReason: 'none'
  })
})

it('resolves bare Windows CLIs in long-PATH tail directories while keeping child PATH bounded', async () => {
  vi.useRealTimers()
  const tailDir = await mkdtemp(join(tmpdir(), 'orca-win-tail-cli-'))
  try {
    const exe = join(tailDir, 'tail-agent.exe')
    const cmd = join(tailDir, 'tail-agent.cmd')
    const doubleExtCmd = join(tailDir, 'tail-agent.exe.cmd')
    await writeFile(exe, '')
    await writeFile(cmd, '')
    await writeFile(doubleExtCmd, '')
    const longPath = [
      ...Array.from(
        { length: 340 },
        (_, i) => `C:\\vendor\\dir-${String(i).padStart(3, '0')}\\${'a'.repeat(80)}`
      ),
      tailDir
    ].join(';')
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: longPath }
    delete env.Path

    const read = readAgentCliVersion({ program: 'tail-agent', cwd: tailDir, env })
    await vi.waitFor(() => {
      send({ type: 'ready' })
      expect(launches()).toHaveLength(1)
    })
    const { id, spec } = latest('spawn')
    expect(spec.program).toBe(exe)
    expect((spec.env?.PATH ?? '').length).toBeLessThanOrEqual(30_720)
    close(id, 'tail-agent 1.2.3\n')
    expect(await read).toEqual({ version: '1.2.3' })

    const explicitRead = readAgentCliVersion({ program: 'tail-agent.exe', cwd: tailDir, env })
    await vi.waitFor(() => {
      expect(launches()).toHaveLength(2)
    })
    const explicitLaunch = latest('spawn')
    expect(explicitLaunch.spec.program).toBe(exe)
    close(explicitLaunch.id, 'tail-agent 1.2.3\n')
    expect(await explicitRead).toEqual({ version: '1.2.3' })

    const planted = join(tailDir, 'planted.exe')
    await writeFile(planted, '')
    const relativePathEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `.;${Array.from({ length: 340 }, (_, i) => `C:\\vendor\\dir-${String(i).padStart(3, '0')}\\${'a'.repeat(80)}`).join(';')}`
    }
    delete relativePathEnv.Path
    expect(
      await readAgentCliVersion({ program: 'planted', cwd: tailDir, env: relativePathEnv })
    ).toEqual({ version: null, started: false })
    expect(launches()).toHaveLength(2)

    expect(
      await readAgentCliVersion({ program: 'definitely-missing-agent', cwd: tailDir, env })
    ).toEqual({ version: null, started: false })
    expect(launches()).toHaveLength(2)
  } finally {
    await rm(tailDir, { recursive: true, force: true })
  }
})
